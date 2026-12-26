import { openDatabase, transaction } from '../server/database.js'
const [id, role] = process.argv.slice(2)
if (!/^[1-9]\d*$/.test(id) || !['admin', 'validator'].includes(role))
  throw new Error('Pass an existing verified account ID and admin or validator.')
const pool = openDatabase()
try {
  await transaction(pool, async (client) => {
    const { rowCount } = await client.query(
      "UPDATE users SET role=$1 WHERE id=$2 AND NOT disabled AND password_hash IS NOT NULL AND role='user'",
      [role, id],
    )
    if (!rowCount) throw new Error('No eligible customer with that ID.')
    await client.query('DELETE FROM sessions WHERE user_id=$1', [id])
    await client.query('DELETE FROM password_resets WHERE user_id=$1', [id])
  })
  console.log('Role assigned. Sign in again.')
} finally {
  await pool.end()
}
