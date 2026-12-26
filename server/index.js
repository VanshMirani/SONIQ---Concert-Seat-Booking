import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import express from 'express'
import { createApp } from './app.js'
import { openDatabase, migrate } from './database.js'
import { resetMailer } from './auth.js'
import { createGateway } from './payments.js'

export async function startServer({ openInbox, createFrontend } = {}) {
  const hosted = process.env.RENDER === 'true'
  const secure = hosted || process.env.NODE_ENV === 'production'
  const origin = URL.parse(process.env.APP_ORIGIN)?.origin
  if (process.env.APP_ORIGIN && !origin) throw new Error('Set APP_ORIGIN to a valid site origin.')
  if (secure && !origin?.startsWith('https://')) throw new Error('Set APP_ORIGIN to the public HTTPS origin.')
  if (secure && openInbox) throw new Error('Local recovery is unavailable on hosted or production servers.')
  const pool = openDatabase(process.env.DATABASE_URL)
  const port = Number(process.env.PORT || 3001)
  const host = hosted ? '0.0.0.0' : '127.0.0.1'
  async function initApp(inbox) {
    await migrate(pool)
    return createApp({
      pool,
      secure,
      origin,
      proxy: hosted,
      gateway: createGateway(),
      sendReset: inbox?.sendReset ?? resetMailer(origin),
    })
  }
  return startServices({ pool, openInbox, initApp, host, port, createFrontend })
}

// Each resource is owned only after it opens. Dispose in reverse order even
// when a later startup step (including the Vite bind) or another close fails.
export async function startServices({ pool, openInbox, initApp, host, port, createFrontend }) {
  const resources = new AsyncDisposableStack()
  let closing
  const close = () => (closing ??= resources.disposeAsync())
  try {
    resources.defer(() => pool.end())
    const inbox = await openInbox?.(pool)
    if (inbox) resources.defer(() => inbox.close())
    const app = await initApp(inbox)
    resources.defer(() => app.locals.close())
    const dist = fileURLToPath(new URL('../dist/', import.meta.url))
    const index = join(dist, 'index.html')
    if (existsSync(index)) {
      app.use(express.static(dist))
      app.get('/{*path}', (req, res) => res.sendFile(index))
    }
    const server = app.listen(port, host)
    await once(server, 'listening')
    resources.defer(() => new Promise((resolve) => server.close(resolve)))
    const frontend = await createFrontend?.()
    if (frontend) {
      resources.defer(() => frontend.close())
      await frontend.listen()
      frontend.printUrls()
    }
    const shutdown = () =>
      close().catch(() => {
        console.error('SONIQ could not close all services cleanly.')
        process.exitCode = 1
      })
    for (const signal of ['SIGINT', 'SIGTERM']) {
      process.once(signal, shutdown)
      resources.defer(() => process.off(signal, shutdown))
    }
    console.log('SONIQ listening on ' + host + ' port ' + port)
    return { close }
  } catch (error) {
    // Keep the original startup error, even if a cleanup callback also fails.
    await close().catch(() => console.error('SONIQ startup cleanup failed.'))
    throw error
  }
}

if (import.meta.main) await startServer()
