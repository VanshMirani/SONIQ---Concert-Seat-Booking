import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import pg from 'pg'
import { seedConcerts } from './seed.js'

function safeInteger(value) {
  const number = Number(value)
  if (!Number.isSafeInteger(number)) throw new RangeError('Database integer exceeds the safe JS range.')
  return number
}

// Application dates, counts and totals are all safe integers. Limit this
// conversion to SONIQ's pool instead of changing pg's global type parsers.
const types = {
  getTypeParser(oid, format) {
    if (oid === pg.types.builtins.INT8 && format !== 'binary') return safeInteger
    return pg.types.getTypeParser(oid, format)
  },
}

export function openDatabase(connectionString = process.env.DATABASE_URL, { schema, max = 10 } = {}) {
  if (!connectionString || !URL.canParse(connectionString)) {
    throw new Error('Set DATABASE_URL to a PostgreSQL connection URL.')
  }
  const url = new URL(connectionString)
  if (!['postgres:', 'postgresql:'].includes(url.protocol)) throw new Error('Use a PostgreSQL URL.')
  if (schema && !/^[a-z][a-z0-9_]{0,62}$/.test(schema)) throw new Error('Invalid schema.')

  const host = url.searchParams.getAll('host').at(-1) || url.hostname
  const local = host.startsWith('/') || ['localhost', '127.0.0.1', '[::1]'].includes(host)
  const useTLS = !local || ['require', 'verify-ca', 'verify-full'].includes(url.searchParams.get('sslmode'))
  // pg otherwise lets URL query parameters override certificate validation.
  for (const key of ['ssl', 'sslmode', 'sslrootcert', 'sslcert', 'sslkey', 'uselibpqcompat']) {
    url.searchParams.delete(key)
  }
  if (schema) url.searchParams.set('options', '-c search_path=' + schema)
  const ca = process.env.DATABASE_CA_CERT?.replaceAll('\\n', '\n')
  const pool = new pg.Pool({
    connectionString: url.toString(),
    types,
    max,
    ssl: useTLS ? { rejectUnauthorized: true, ...(ca && { ca }) } : false,
    connectionTimeoutMillis: 10_000,
    idleTimeoutMillis: 30_000,
    statement_timeout: 30_000,
    lock_timeout: 8_000,
    idle_in_transaction_session_timeout: 30_000,
    application_name: 'soniq',
  })
  pool.on('error', (error) => console.error('Idle database connection closed.', error.code))
  return pool
}

// All statements, including rollback, must run on the same physical connection.
export async function transaction(pool, work) {
  const client = await pool.connect()
  let discard = false
  try {
    await client.query('BEGIN')
    const result = await work(client)
    await client.query('COMMIT')
    return result
  } catch (error) {
    try {
      await client.query('ROLLBACK')
    } catch {
      discard = true
    }
    throw error
  } finally {
    client.release(discard)
  }
}

// Append new migration files here. Never silently apply a modified migration
// to an existing database or partially initialize two replicas at the same time.
const migrations = ['schema.sql', 'commerce.sql']
export async function migrate(pool) {
  return transaction(pool, async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext('soniq.migrate'), hashtext(current_schema()))")
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version TEXT PRIMARY KEY,
        checksum TEXT NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )`)
    const applied = await client.query('SELECT version, checksum FROM schema_migrations')
    const pending = []
    for (const version of migrations) {
      const sql = readFileSync(new URL(version, import.meta.url), 'utf8')
      const checksum = createHash('sha256').update(sql.replaceAll('\r\n', '\n')).digest('hex')
      const previous = applied.rows.find((row) => row.version === version)
      if (previous) {
        if (previous.checksum !== checksum) throw new Error('Migration checksum mismatch for ' + version)
        continue
      }
      await client.query(sql)
      await client.query('INSERT INTO schema_migrations(version, checksum) VALUES ($1,$2)', [
        version,
        checksum,
      ])
      pending.push(version)
    }
    return pending
  })
}

export function seed(pool) {
  return transaction(pool, seedConcerts)
}
