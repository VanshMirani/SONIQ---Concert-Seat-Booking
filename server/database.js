import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { seedConcerts } from './seed.js'

export const defaultPath = fileURLToPath(new URL('../data/soniq-demo.sqlite', import.meta.url))
const applicationId = 0x534e4951 // SNIQ. Never upgrade a different SQLite file in place.
const booleans = new Set(['disabled', 'featured', 'trending', 'layoutLocked', 'hasBookings', 'legacy'])
const queues = new Map()

// DatabaseSync blocks the event loop while waiting for a lock. Queue operations on
// the same file, including other handles, so an awaiting writer can always finish.
function enqueue(key, work) {
  const result = (queues.get(key) ?? Promise.resolve()).then(work)
  const finish = () => {
    if (queues.get(key) === tail) queues.delete(key)
  }
  const tail = result.then(finish, finish)
  queues.set(key, tail)
  return result
}

function rowValues(record) {
  const row = { ...record }
  for (const [key, value] of Object.entries(row)) {
    if (booleans.has(key) && value !== null) row[key] = Boolean(value)
    if (value instanceof Uint8Array) row[key] = Buffer.from(value)
  }
  return row
}

// SQLite accepts $1, $2, ... as named parameters. Keep repeated and out-of-order
// bindings intact without interpolating values or rewriting SQL at runtime.
function query(db, sql, values = []) {
  const statement = db.prepare(sql)
  const parameters = {}
  values.forEach((value, index) => {
    parameters['$' + (index + 1)] = typeof value === 'boolean' ? Number(value) : (value ?? null)
  })
  if (statement.columns().length) {
    const rows = statement.all(parameters).map(rowValues)
    return { rows, rowCount: rows.length }
  }
  return { rows: [], rowCount: statement.run(parameters).changes }
}

export function sqlitePath(filename) {
  if (filename === ':memory:') return filename
  if (
    typeof filename !== 'string' ||
    !filename.endsWith('.sqlite') ||
    /^[a-z][\w+.-]*:/i.test(filename.trim()) ||
    filename.startsWith('//') ||
    filename.includes('\0') ||
    filename.includes('\\')
  )
    throw new Error('Use a local .sqlite file path.')
  const path = resolve(filename)
  for (const directory of ['public', 'dist']) {
    const root = fileURLToPath(new URL('../' + directory + '/', import.meta.url))
    if (path.startsWith(root)) throw new Error('Keep the database outside publicly served directories.')
  }
  return path
}

export function openDatabase(filename = process.env.SQLITE_PATH || defaultPath) {
  const path = sqlitePath(filename)
  const memory = path === ':memory:'
  if (!memory) mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(path, { allowExtension: false, enableForeignKeyConstraints: true })
  let key
  try {
    key = memory ? Symbol() : realpathSync(path)
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON')
    const id = db.prepare('PRAGMA application_id').get().application_id
    if (id !== applicationId && (id !== 0 || db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get()))
      throw new Error('Refusing an unrecognized SQLite database. Import a legacy snapshot into a fresh file.')
    db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL')
    db.function('soniq_ticket', { directOnly: true }, () => randomUUID())
    db.function(
      'soniq_lower',
      { deterministic: true, directOnly: true },
      (text) => text?.toLowerCase() ?? null,
    )
  } catch (error) {
    db.close()
    throw error
  }

  let closing
  const run = (work) => (closing ? Promise.reject(new Error('Database is closing.')) : enqueue(key, work))
  return {
    filename: memory ? path : key,
    get ending() {
      return Boolean(closing)
    },
    end() {
      return (closing ??= enqueue(key, () => db.close()))
    },
    query: (sql, values) => run(() => query(db, sql, values)),
    transaction(work) {
      return run(async () => {
        db.exec('BEGIN IMMEDIATE')
        try {
          const result = await work({
            query: async (sql, values) => query(db, sql, values),
            exec: (sql) => db.exec(sql),
          })
          db.exec('COMMIT')
          return result
        } catch (error) {
          if (db.isTransaction) db.exec('ROLLBACK')
          throw error
        }
      })
    },
  }
}

export function transaction(pool, work) {
  return pool.transaction(work)
}

const migrations = ['schema.sql', 'commerce.sql']
export async function migrate(pool) {
  return transaction(pool, async (client) => {
    client.exec(`PRAGMA application_id=${applicationId};
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version TEXT PRIMARY KEY,
        checksum TEXT NOT NULL,
        applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      ) STRICT`)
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
      client.exec(sql)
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
