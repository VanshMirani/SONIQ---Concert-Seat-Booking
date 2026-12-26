import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import express from 'express'
import { createApp } from './app.js'
import { openDatabase, migrate } from './database.js'
import { resetMailer } from './auth.js'
import { createGateway } from './payments.js'

const hosted = process.env.RENDER === 'true'
const secure = hosted || process.env.NODE_ENV === 'production'
const origin = process.env.APP_ORIGIN ? new URL(process.env.APP_ORIGIN).origin : null
if (secure && !origin?.startsWith('https://')) throw new Error('Set APP_ORIGIN to the public HTTPS origin.')
const pool = openDatabase(process.env.DATABASE_URL)
await migrate(pool)
const app = createApp({
  pool,
  secure,
  origin,
  proxy: hosted,
  gateway: createGateway(),
  sendReset: resetMailer(origin),
})
const dist = fileURLToPath(new URL('../dist/', import.meta.url))
const index = join(dist, 'index.html')
if (existsSync(index)) {
  app.use(express.static(dist))
  app.get('/{*path}', (req, res) => res.sendFile(index))
}
const port = Number(process.env.PORT || 3001)
const host = hosted ? '0.0.0.0' : '127.0.0.1'
const server = app.listen(port, host, () => console.log('SONIQ listening on ' + host + ' port ' + port))
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () =>
    server.close(async () => {
      await app.locals.close()
      await pool.end()
    }),
  )
}
