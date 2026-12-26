import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import express from 'express'
import { chromium } from 'playwright'
import { testDatabase, START } from '../test/fixture.js'
import { createApp } from '../server/app.js'
import { seed, migrate } from '../server/database.js'

// Serve the production bundle against a disposable SQLite file.
// No configured gateway, mail service or external user account is used.
export async function browserFixture({ gateway = null, sendReset = null } = {}) {
  const began = Date.now()
  const now = () => START + Date.now() - began
  const cleanup = []
  let database,
    pool,
    server,
    app,
    port = 0,
    browser
  async function start() {
    app = createApp({ pool, now, gateway, sendReset, cleanupIntervalMs: 1500 })
    app.use(express.static(resolve('dist')))
    app.get('/{*path}', (req, res) => res.sendFile(resolve('dist/index.html')))
    server = app.listen(port, '127.0.0.1')
    await once(server, 'listening')
    port = server.address().port
  }
  async function stop() {
    if (!server) return
    await new Promise((done) => {
      server.close(done)
      server.closeAllConnections()
    })
    await app.locals.close()
    await pool.end()
    server = null
  }
  async function restart() {
    await stop()
    pool = database.connect()
    await migrate(pool)
    await start()
  }
  async function close() {
    try {
      await browser?.close()
    } finally {
      try {
        await stop()
      } finally {
        for (const fn of cleanup) await fn()
      }
    }
  }
  try {
    database = await testDatabase({ after: (fn) => cleanup.push(fn) })
    pool = database.pool
    await seed(pool)
    await start()
    const origin = 'http://127.0.0.1:' + port
    browser = await chromium.launch({
      channel: process.env.CHROME_CHANNEL || 'chrome',
      headless: true,
      args: ['--enable-unsafe-swiftshader'],
    })
    let userCount = 0
    async function guest(options = {}) {
      const context = await browser.newContext({ viewport: { width: 1920, height: 1080 }, ...options })
      const page = await context.newPage()
      await page.addInitScript((delta) => {
        const RealDate = Date
        window.Date = class extends RealDate {
          constructor(...args) {
            super(...(args.length ? args : [RealDate.now() + delta]))
          }
          static now() {
            return RealDate.now() + delta
          }
        }
      }, now() - Date.now())
      page.setDefaultTimeout(7000)
      return { context, page }
    }
    async function account(role = 'user', options = {}) {
      const { context, page } = await guest(options)
      const name = role === 'admin' ? 'Dev Patel' : role === 'validator' ? 'Zoya Khan' : 'Mira Shah'
      const email =
        name.replace(' ', '.').toLowerCase() +
        (role === 'user' && userCount++ ? '+' + randomUUID().slice(0, 5) : '') +
        '@example.com'
      const result = await context.request.post(origin + '/api/auth/signup', {
        data: { name, email, password: 'Qa1!' + randomUUID() },
      })
      if (!result.ok()) throw Error('QA account setup failed ' + result.status())
      const { user } = await result.json()
      if (role !== 'user') await pool.query('UPDATE users SET role=$1 WHERE id=$2', [role, user.id])
      return { context, page, user: { ...user, role } }
    }
    return {
      get pool() {
        return pool
      },
      browser,
      origin,
      account,
      guest,
      close,
      restart,
    }
  } catch (e) {
    await close()
    throw e
  }
}
