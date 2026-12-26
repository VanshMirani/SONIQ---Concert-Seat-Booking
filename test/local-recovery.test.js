import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { inspect } from 'node:util'
import express from 'express'
import { bindInbox, checkLocalRecovery, collectLink, startInbox } from '../scripts/local-recovery.js'
import { startServices } from '../server/index.js'
import { fixture } from './fixture.js'

test('local recovery rejects hosting, production, SMTP, foreign origins and remote databases', () => {
  const local = { DATABASE_URL: 'postgresql://localhost/soniq' }
  checkLocalRecovery(local)
  checkLocalRecovery({ DATABASE_URL: 'postgresql://localhost/soniq?host=/tmp' })
  for (const invalid of [
    { NODE_ENV: 'production' },
    { RENDER: 'true' },
    { SMTP_URL: 'smtp://localhost' },
    { MAIL_FROM: 'test@example.invalid' },
    { APP_ORIGIN: 'https://example.invalid' },
    { DATABASE_URL: 'postgresql://example.invalid/soniq' },
    { DATABASE_URL: 'postgresql://localhost/soniq?host=remote.invalid' },
  ]) {
    assert.throws(() => checkLocalRecovery({ ...local, ...invalid }))
  }
})

test('local recovery rejects malformed database URLs without retaining the input', () => {
  const marker = randomUUID()
  for (const value of [
    undefined,
    'postgresql://localhost:bad-port/' + marker,
    'https://localhost/' + marker,
  ]) {
    assert.throws(
      () => checkLocalRecovery({ DATABASE_URL: value }),
      (error) => {
        assert.equal(error.message, 'Set DATABASE_URL to the local SONIQ database.')
        assert.equal('input' in error, false)
        assert.equal(inspect(error).includes(marker), false)
        return true
      },
    )
  }
})

// Simulate bind notifications without using a real port or another process's inbox.
function listener(onClose, error) {
  const server = new EventEmitter()
  server.listen = () => {
    queueMicrotask(() => (error ? server.emit('error', error) : server.emit('listening')))
    return server
  }
  server.close = (done) => {
    onClose()
    done()
  }
  return server
}

test('local recovery closes a newly bound inbox on permission failure and leaves occupied paths alone', async () => {
  let closed = 0
  const conflict = new Error('EADDRINUSE')
  const onClose = () => closed++
  const path = 'fixture.sock'
  await assert.rejects(bindInbox(listener(onClose, conflict), path, assert.fail), (e) => e === conflict)
  assert.equal(closed, 0)
  const failure = new Error('permission denied')
  await assert.rejects(
    bindInbox(listener(onClose), path, (file, mode) => {
      assert.equal(file, path)
      assert.equal(mode, 0o600)
      throw failure
    }),
    (e) => e === failure,
  )
  assert.equal(closed, 1)
})

function startup(closed, failure) {
  const release = (name) => () => {
    closed.push(name)
  }
  return {
    pool: { end: release('pool') },
    openInbox: async () => ({ close: release('inbox') }),
    initApp: async () => {
      const app = express()
      app.locals.close = release('app')
      app.listen = listener(release('http'), failure).listen
      return app
    },
  }
}

test('local recovery releases the inbox and pool when app initialization fails', async () => {
  const closed = []
  const failure = new Error('migration failed')
  await assert.rejects(
    startServices({
      ...startup(closed),
      initApp: async () => {
        throw failure
      },
    }),
    (e) => e === failure,
  )
  assert.deepEqual(closed, ['inbox', 'pool'])
})

test('local recovery handles HTTP bind errors before reporting readiness', async (t) => {
  const log = t.mock.method(console, 'log', () => {})
  const closed = []
  const conflict = new Error('EADDRINUSE')
  await assert.rejects(startServices(startup(closed, conflict)), (e) => e === conflict)
  assert.equal(log.mock.callCount(), 0)
  assert.deepEqual(closed, ['app', 'inbox', 'pool'])
})

test('local recovery releases every resource on Vite failure and permits a clean retry', async (t) => {
  const log = t.mock.method(console, 'log', () => {})
  const warn = t.mock.method(console, 'error', () => {})
  const listeners = () => ['SIGINT', 'SIGTERM'].map((signal) => process.listenerCount(signal))
  const initial = listeners()
  const closed = []
  const createError = new Error('Vite unavailable')
  await assert.rejects(
    startServices({
      ...startup(closed),
      createFrontend: async () => {
        throw createError
      },
    }),
    (e) => e === createError,
  )
  assert.deepEqual(closed, ['http', 'app', 'inbox', 'pool'])
  closed.length = 0

  const failure = new Error('port in use')
  const options = startup(closed)
  const frontend = {
    async listen() {
      throw failure
    },
    printUrls: assert.fail,
    async close() {
      closed.push('vite')
      throw new Error('secondary cleanup error')
    },
  }
  options.createFrontend = async () => frontend
  await assert.rejects(startServices(options), (e) => e === failure)
  assert.deepEqual(closed, ['vite', 'http', 'app', 'inbox', 'pool'])
  assert.equal(log.mock.callCount(), 0)
  assert.equal(warn.mock.callCount(), 1)
  assert.deepEqual(listeners(), initial)

  closed.length = 0
  const retry = await startServices({
    ...startup(closed),
    createFrontend: async () => ({
      async listen() {},
      printUrls() {},
      async close() {
        closed.push('vite')
      },
    }),
  })
  await Promise.all([retry.close(), retry.close()])
  assert.equal(log.mock.callCount(), 1)
  assert.deepEqual(closed, ['vite', 'http', 'app', 'inbox', 'pool'])
  assert.deepEqual(listeners(), initial)
})

async function setup(t) {
  const workspace = randomUUID()
  let inbox
  const sendReset = (message) => inbox.sendReset(message)
  sendReset.localOnly = true
  const f = await fixture(t, { sendReset })
  inbox = await startInbox(f.pool, { now: f.now, workspace })
  t.after(() => inbox.close())
  const owner = await f.signup()
  const request = (email) => f.request('/auth/forgot-password', null, { email }, 202)
  const collect = (email = owner.email) => collectLink(email, workspace)
  return { f, owner, request, collect }
}

test('private inbox never discloses account existence or a link over HTTP, and only allows one pickup', async (t) => {
  const { f, owner, request, collect } = await setup(t)
  const unknown = 'missing@example.invalid'
  const reply = await request(owner.email)
  assert.deepEqual(reply, { ok: true, delivery: 'local' })
  assert.deepEqual(await request(unknown), reply)
  assert.equal(await collect(unknown), null)
  const links = await Promise.all([collect(owner.email.toUpperCase()), collect()])
  assert.equal(links.filter(Boolean).length, 1)
  const url = new URL(links.find(Boolean))
  assert.equal(url.origin + url.pathname, 'http://127.0.0.1:5173/reset-password')
  assert.equal(url.search, '')
  const password = 'Test9' + randomUUID()
  const change = (expected) =>
    f.request('/auth/reset-password', null, { token: url.hash.slice(1), password }, expected)
  await change(200)
  await change(400)
  assert.equal((await f.request('/auth/me', owner.cookie)).user, null)
  assert.ok(await f.login({ email: owner.email, password }))
})

test('the inbox discards expired and revoked messages and only delivers the latest reset', async (t) => {
  const { f, owner, request, collect } = await setup(t)
  await request(owner.email)
  f.advance(20 * 60 * 1000)
  assert.equal(await collect(), null)
  await request(owner.email)
  await f.pool.query('DELETE FROM password_resets WHERE user_id=$1', [owner.user.id])
  assert.equal(await collect(), null)
  await request(owner.email)
  await request(owner.email)
  assert.ok(await collect())
  assert.equal(await collect(), null)
})
