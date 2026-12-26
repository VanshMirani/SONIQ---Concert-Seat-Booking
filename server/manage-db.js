import { openDatabase, migrate, seed } from './database.js'

const [action, source] = process.argv.slice(2)
if (!['migrate', 'seed', 'import'].includes(action) || (action === 'import' && !source)) {
  throw new Error('Use db:migrate, db:seed or db:import -- /path/to/legacy.sqlite')
}
const pool = openDatabase()
try {
  const applied = await migrate(pool)
  console.log('Migrations applied:', applied.length ? applied.join(', ') : 'none')
  if (action === 'seed') console.log('New concerts seeded:', await seed(pool))
  if (action === 'import') {
    const { importSqlite } = await import('./import-sqlite.js')
    console.log('Imported rows by table:', await importSqlite(pool, source))
    console.log('Legacy users are disabled. Demo sessions were excluded and outstanding leases released.')
  }
} catch (error) {
  // A PostgreSQL detail field may include customer information.
  console.error('Database operation failed:', error.code || error.message)
  process.exitCode = 1
} finally {
  await pool.end()
}
