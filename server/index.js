import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import express from 'express'
import { createApp } from './app.js'

const app = createApp()
const dist = fileURLToPath(new URL('../dist/', import.meta.url))
const index = join(dist, 'index.html')
if (existsSync(index)) {
  app.use(express.static(dist))
  app.get('/{*path}', (req, res) => res.sendFile(index))
}

const port = Number(process.env.PORT || 3001)
const server = app.listen(port, '127.0.0.1', () => {
  console.log('SONIQ listening on http://127.0.0.1:' + port)
})

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => server.close(() => app.locals.close()))
}
