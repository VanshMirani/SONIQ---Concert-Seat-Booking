import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createApp } from '../server/app.js'
import { migrate, openDatabase, seed } from '../server/database.js'

export const START = Date.parse('2027-01-01T00:00:00Z')

// Never point an isolated test at DATABASE_URL. Each test creates and owns
// one randomly named schema, including its own migration ledger and indexes.
export async function testDatabase(t, shutdown) {
  const url = process.env.TEST_DATABASE_URL
  if (!url || url === process.env.DATABASE_URL)
    throw new Error('Use npm test or a separate TEST_DATABASE_URL.')
  const schema = 'soniq_test_' + randomUUID().replaceAll('-', '')
  const manager = openDatabase(url, { max: 1 })
  const pools = new Set()
  function connect() {
    const pool = openDatabase(url, { schema })
    pools.add(pool)
    return pool
  }
  let created = false
  t.after(async () => {
    try {
      await shutdown?.()
      for (const pool of pools) {
        if (!pool.ending) await pool.end()
      }
      if (created) await manager.query('DROP SCHEMA ' + schema + ' CASCADE')
    } finally {
      await manager.end()
    }
  })
  await manager.query('CREATE SCHEMA ' + schema)
  created = true
  const pool = connect()
  await migrate(pool)
  return { pool, connect }
}

export function httpClient(origin) {
  async function send(path, cookie, data, method, expected) {
    const response = await fetch(origin + '/api' + path, {
      method,
      headers: {
        ...(cookie && { Cookie: cookie }),
        ...(data && { 'Content-Type': 'application/json' }),
      },
      body: data ? JSON.stringify(data) : undefined,
    })
    const body = response.status === 204 ? null : await response.json()
    const statuses = Array.isArray(expected) ? expected : [expected]
    assert.ok(
      statuses.includes(response.status),
      [method, path, 'expected', expected, 'got', response.status, body?.error?.message].join(' '),
    )
    if (!response.ok) assert.ok(body.error?.code && body.error?.message, 'expected a structured API error')
    return { body, cookie: response.headers.get('set-cookie')?.split(';')[0] }
  }
  async function request(path, cookie, body, expected = 200, method = body ? 'POST' : 'GET') {
    return (await send(path, cookie, body, method, expected)).body
  }
  async function login({ email, password }) {
    const { cookie } = await send('/auth/login', null, { email, password }, 'POST', 200)
    assert.ok(cookie)
    return cookie
  }
  return { request, send, login }
}

export async function fixture(t, options = {}) {
  const instances = new Set()
  const { pool, connect } = await testDatabase(t, async () => {
    for (const close of instances) await close()
  })
  await seed(pool)
  let time = START
  const now = () => time

  async function start(db) {
    const app = createApp({ now, cleanupIntervalMs: 0, gateway: null, ...options, pool: db })
    const server = app.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const origin = 'http://127.0.0.1:' + server.address().port
    async function close() {
      await new Promise((resolve) => server.close(resolve))
      await app.locals.close()
      instances.delete(close)
    }
    instances.add(close)
    return { pool: db, origin, close, ...httpClient(origin) }
  }
  let running = await start(pool)

  async function signup(role = 'user') {
    const email = 'test-' + randomUUID() + '@example.com'
    const password = 'Aa1!' + randomUUID()
    const { body, cookie } = await running.send(
      '/auth/signup',
      null,
      {
        name: 'Test Visitor',
        email,
        password,
        phone: '9876543210',
      },
      'POST',
      201,
    )
    assert.ok(cookie)
    if (role !== 'user') {
      await running.pool.query('UPDATE users SET role = $1 WHERE id = $2', [role, body.user.id])
    }
    return { cookie, user: { ...body.user, role }, email, password }
  }
  return {
    get pool() {
      return running.pool
    },
    get origin() {
      return running.origin
    },
    now,
    signup,
    advance: (ms) => {
      time += ms
    },
    request: (...args) => running.request(...args),
    login: (...args) => running.login(...args),
    async restart() {
      await running.close()
      await running.pool.end()
      const next = connect()
      await migrate(next)
      running = await start(next)
      return running.origin
    },
    peer: () => start(connect()),
  }
}
