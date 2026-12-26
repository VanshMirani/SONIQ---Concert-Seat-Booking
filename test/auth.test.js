import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { fixture } from './fixture.js'

const password = () => 'Aa1!' + randomUUID()
const digest = (value) => createHash('sha256').update(value).digest('hex')
const me = async (f, cookie) => (await f.request('/auth/me', cookie)).user
const person = () => ({
  name: '  Maya   Shah  ',
  email: '  Visitor@Example.COM ',
  phone: '+91 (555) 123-4567',
  password: password(),
})
const concertId = 'neon-nights'

test('signup validates input, normalizes identity, hashes passwords and never grants a requested role', async (t) => {
  const f = await fixture(t)
  const input = person()
  for (const invalid of [
    { email: 'bad-address' },
    { email: 'bad..address@example.com' },
    { email: 'bad@-example.com' },
    { name: '<invalid>' },
    { phone: '123' },
    { password: 'small1' },
    { password: 'letters without digits' },
    { password: '0'.repeat(20) },
    { password: 'Aa1' + 'a'.repeat(126) },
  ]) {
    await f.request('/auth/signup', null, { ...input, ...invalid }, 400)
  }
  const { user } = await f.request('/auth/signup', null, { ...input, role: 'admin' }, 201)
  assert.deepEqual(user, {
    id: user.id,
    name: 'Maya Shah',
    email: 'visitor@example.com',
    phone: '+915551234567',
    role: 'user',
  })
  const { rows } = await f.pool.query('SELECT password_hash FROM users WHERE id=$1', [user.id])
  assert.match(rows[0].password_hash, /^argon2id\$/)
  assert.ok(!rows[0].password_hash.includes(input.password))
  const duplicate = await f.request('/auth/signup', null, { ...input, email: user.email }, 409)
  assert.equal(duplicate.error.code, 'DUPLICATE_EMAIL')
  const cookie = await f.login(input)
  assert.deepEqual(await me(f, cookie), user)
})

test('concurrent duplicate registrations create exactly one account and one session', async (t) => {
  const f = await fixture(t)
  const input = person()
  const results = await Promise.all(
    ['visitor@example.com', 'Visitor@Example.COM'].map((email) =>
      f.request('/auth/signup', null, { ...input, email }, [201, 409]),
    ),
  )
  assert.equal(results.filter((result) => result.user).length, 1)
  assert.equal(results.filter((result) => result.error?.code === 'DUPLICATE_EMAIL').length, 1)
  assert.equal((await f.pool.query('SELECT count(*) AS count FROM sessions')).rows[0].count, 1)
})

test('secure cookies are opaque, limited to the host and replaced on login, then revoked on logout', async (t) => {
  const f = await fixture(t, { secure: true })
  const owner = await f.signup()
  assert.match(owner.cookie, /^__Host-soniq=[\w-]{43}$/)
  const login = await fetch(f.origin + '/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: owner.cookie },
    body: JSON.stringify({ email: owner.email, password: owner.password }),
  })
  assert.equal(login.status, 200)
  assert.deepEqual((await login.json()).user, owner.user)
  assert.equal(login.headers.get('cache-control'), 'no-store')
  const header = login.headers.get('set-cookie')
  for (const flag of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/', 'Max-Age=604800']) {
    assert.ok(header.split('; ').includes(flag))
  }
  assert.doesNotMatch(header, /Domain=/i)
  const cookie = header.split(';')[0]
  assert.notEqual(cookie, owner.cookie)
  assert.equal(await me(f, owner.cookie), null)
  const { rows } = await f.pool.query('SELECT token_hash FROM sessions WHERE user_id=$1', [owner.user.id])
  assert.deepEqual(rows, [{ token_hash: digest(cookie.split('=')[1]) }])
  await f.restart()
  assert.deepEqual(await me(f, cookie), owner.user)
  await f.request('/auth/logout', cookie, {})
  assert.equal(await me(f, cookie), null)
  await f.request('/bookings', cookie, null, 401)
})

test('expiry is server-controlled and private routes stay closed to anonymous visitors', async (t) => {
  const f = await fixture(t)
  const { cookie, user } = await f.signup()
  f.advance(7 * 86400000 - 1)
  assert.deepEqual(await me(f, cookie), user)
  f.advance(1)
  assert.equal(await me(f, cookie), null)
  assert.equal(await me(f, cookie + 'x'), null)
  assert.ok((await f.request('/concerts')).length)
  assert.ok((await f.request('/concerts/' + concertId + '/seats')).seats.length)
  await f.request('/holds', cookie, { concertId, seatIds: ['A1'] }, 401)
  for (const path of [
    '/bookings',
    '/payments/history',
    '/favourites',
    '/admin/refunds',
    '/scanner/attendance',
  ]) {
    await f.request(path, null, null, 401)
  }
  await f.request('/users', null, null, 404)
  await f.request('/demo-session', null, {}, 404)
})

test('wrong-password, missing and disabled accounts are denied alike, including existing disabled sessions', async (t) => {
  const f = await fixture(t)
  const owner = await f.signup()
  const denied = await f.request('/auth/login', null, { email: owner.email, password: password() }, 401)
  const missing = await f.request(
    '/auth/login',
    null,
    { email: 'unknown@example.com', password: owner.password },
    401,
  )
  assert.deepEqual(missing, denied)
  await f.pool.query('UPDATE users SET disabled=TRUE WHERE id=$1', [owner.user.id])
  const blocked = await f.request('/auth/login', null, { email: owner.email, password: owner.password }, 401)
  assert.deepEqual(blocked, denied)
  assert.equal(await me(f, owner.cookie), null)
  await f.request('/profile', owner.cookie, { name: 'Inactive Visitor' }, 401, 'PATCH')
})

test('profile and favourites are private, role-safe, idempotent and durable across restart', async (t) => {
  const f = await fixture(t)
  const a = await f.signup()
  const b = await f.signup()
  const update = {
    name: '  Asha Soni  ',
    phone: '+91 555 123 4567',
    id: b.user.id,
    role: 'admin',
    email: b.email,
  }
  await f.request('/profile', null, update, 401, 'PATCH')
  await f.request('/profile', a.cookie, { ...update, phone: 'n/a' }, 400, 'PATCH')
  const { user } = await f.request('/profile', a.cookie, update, 200, 'PATCH')
  assert.deepEqual(user, { ...a.user, name: 'Asha Soni', phone: '+915551234567' })
  await f.request('/admin/refunds', a.cookie, null, 403)
  await f.request('/scanner/attendance', a.cookie, null, 403)
  const path = '/favourites/' + concertId
  await f.request('/favourites/nonexistent', a.cookie, {}, 404, 'PUT')
  await f.request(path, a.cookie, {}, 200, 'PUT')
  await f.request(path, a.cookie, {}, 200, 'PUT')
  await f.restart()
  assert.deepEqual(await me(f, a.cookie), user)
  assert.deepEqual(await me(f, b.cookie), b.user)
  assert.deepEqual(await f.request('/favourites', b.cookie), [])
  await f.request(path, b.cookie, null, 200, 'DELETE')
  assert.deepEqual(await f.request('/favourites', a.cookie), [concertId])
  await f.request(path, a.cookie, null, 200, 'DELETE')
  assert.deepEqual(await f.request('/favourites', a.cookie), [])
})

test('password recovery only mails known addresses and uses a single-use hashed token that revokes all sessions', async (t) => {
  const mail = []
  const f = await fixture(t, { sendReset: async (message) => mail.push(message) })
  const owner = await f.signup()
  const second = await f.login(owner)
  const request = (email) => f.request('/auth/forgot-password', null, { email }, 202)
  assert.deepEqual(await request('unknown@example.com'), { ok: true })
  assert.equal(mail.length, 0)
  assert.deepEqual(await request(owner.email), { ok: true })
  assert.equal(mail.length, 1)
  assert.equal(mail[0].email, owner.email)
  const { token } = mail[0]
  const { rows } = await f.pool.query('SELECT token_hash,expires_at FROM password_resets WHERE user_id=$1', [
    owner.user.id,
  ])
  assert.deepEqual(rows, [{ token_hash: digest(token), expires_at: f.now() + 1200000 }])
  const changed = password()
  await f.request('/auth/reset-password', null, { token, password: 'short' }, 400)
  const use = () => f.request('/auth/reset-password', null, { token, password: changed }, [200, 400])
  const results = await Promise.all([use(), use()])
  assert.equal(results.filter((r) => r.ok).length, 1)
  assert.equal(results.filter((r) => r.error?.code === 'RESET_EXPIRED').length, 1)
  assert.equal(await me(f, owner.cookie), null)
  assert.equal(await me(f, second), null)
  await f.request('/auth/login', null, { email: owner.email, password: owner.password }, 401)
  assert.deepEqual(await me(f, await f.login({ email: owner.email, password: changed })), owner.user)
})

test('new password reset links replace older ones and expire exactly at 20 minutes', async (t) => {
  const mail = []
  const f = await fixture(t, { sendReset: async (message) => mail.push(message) })
  const { email, cookie, user } = await f.signup()
  for (let i = 0; i < 2; i++) await f.request('/auth/forgot-password', null, { email }, 202)
  const reset = (token) => f.request('/auth/reset-password', null, { token, password: password() }, 400)
  assert.equal((await reset(mail[0].token)).error.code, 'RESET_EXPIRED')
  f.advance(1200000)
  assert.equal((await reset(mail[1].token)).error.code, 'RESET_EXPIRED')
  assert.deepEqual(await me(f, cookie), user)
})

test('missing mail configuration reports recovery unavailable and never exposes a reset link', async (t) => {
  const f = await fixture(t)
  const owner = await f.signup()
  const unavailable = await f.request('/auth/forgot-password', null, { email: owner.email }, 503)
  assert.equal(unavailable.error.code, 'MAIL_DISABLED')
  assert.equal((await f.pool.query('SELECT * FROM password_resets')).rowCount, 0)
})

test('cross-origin and non-JSON writes fail before mutation', async (t) => {
  const f = await fixture(t)
  const { cookie, user } = await f.signup()
  for (const [headers, expected] of [
    [{ Origin: 'https://other.example' }, 403],
    [{ 'Sec-Fetch-Site': 'cross-site' }, 403],
    [{ 'Content-Type': 'text/plain' }, 415],
  ]) {
    const result = await fetch(f.origin + '/api/profile', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: cookie, ...headers },
      body: JSON.stringify({ name: 'Unauthorized edit' }),
    })
    assert.equal(result.status, expected)
    assert.ok((await result.json()).error.code)
  }
  assert.deepEqual(await me(f, cookie), user)
})

test('authentication rate limiting throttles repeated attempts without blocking public browsing', async (t) => {
  const f = await fixture(t)
  for (let i = 0; i < 25; i++) await f.request('/auth/login', null, {}, 400)
  const refusal = await f.request('/auth/login', null, {}, 429)
  assert.equal(refusal.error.code, 'RATE_LIMIT')
  assert.ok((await f.request('/concerts')).length)
})
