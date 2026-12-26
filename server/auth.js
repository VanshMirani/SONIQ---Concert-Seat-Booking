import { argon2, randomBytes, createHash, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import nodemailer from 'nodemailer'
import { rateLimit } from 'express-rate-limit'
import { transaction } from './database.js'
import { ApiError } from './catalog.js'

const derive = promisify(argon2)
const hash = (token) => createHash('sha256').update(token).digest('hex')
const makeToken = () => randomBytes(32).toString('base64url')
const week = 7 * 86400 * 1000
const publicFields = 'id, name, email, phone, role'

function invalid(message) {
  throw new ApiError(400, 'INVALID_INPUT', message)
}
function personal({ name, phone = '' }) {
  if (typeof name !== 'string' || !/^[^\p{Cc}<>]{2,70}$/u.test(name.trim()))
    invalid('Enter your full name (2–70 characters).')
  if (typeof phone !== 'string' || (phone.trim() && !/^\+?\d{7,15}$/.test(phone.replace(/[\s()-]/g, ''))))
    invalid('Enter a valid phone number with 7–15 digits.')
  return [name.trim().replace(/\s+/g, ' '), phone.trim().replace(/[\s()-]/g, '')]
}
function address(email) {
  if (typeof email !== 'string') invalid('Enter a valid email address.')
  email = email.toLowerCase().trim()
  const [local, domain] = email.split('@')
  if (
    email.length > 254 ||
    !/^[a-z0-9.!#$%&'*+/=?^_{}|~-]{1,64}@[a-z0-9.-]+\.[a-z]{2,63}$/.test(email) ||
    email.includes('..') ||
    local.startsWith('.') ||
    local.endsWith('.') ||
    domain.split('.').some((part) => !part || part.length > 63 || part.startsWith('-') || part.endsWith('-'))
  )
    invalid('Enter a valid email address.')
  return email
}
function passwordText(value) {
  if (
    typeof value !== 'string' ||
    value.length < 12 ||
    value.length > 128 ||
    !/\p{L}/u.test(value) ||
    !/\d/.test(value)
  )
    invalid('Use 12–128 characters including letters and numbers.')
  return value
}
async function key(message, nonce) {
  return derive('argon2id', { message, nonce, parallelism: 1, memory: 19456, passes: 2, tagLength: 32 })
}
async function passwordHash(password) {
  const salt = randomBytes(16)
  const digest = await key(passwordText(password), salt)
  return ['argon2id', 'v=19', 'm=19456,t=2,p=1', salt.toString('base64'), digest.toString('base64')].join('$')
}
async function matches(password, encoded) {
  // Do the expensive work even when no account matches.
  const [, , , salt, expected] = (encoded || '').split('$')
  const digest = await key(password, salt ? Buffer.from(salt, 'base64') : randomBytes(16))
  return Boolean(expected && timingSafeEqual(digest, Buffer.from(expected, 'base64')))
}
export function resetMailer(origin) {
  const { SMTP_URL, MAIL_FROM } = process.env
  if (!SMTP_URL || !MAIL_FROM || !origin) return null
  const transport = nodemailer.createTransport(SMTP_URL, { requireTLS: true })
  return async ({ email, token }) => {
    const url = new URL('/reset-password', origin)
    url.hash = token
    await transport.sendMail({
      from: MAIL_FROM,
      to: email,
      subject: 'Reset your SONIQ password',
      text:
        'Use this link within 20 minutes to choose a new password. If you did not request a reset, ignore this message.\n\n' +
        url.href,
    })
  }
}

export function registerAuth(api, { pool, now, sendReset, secure }) {
  const cookieName = secure ? '__Host-soniq' : 'soniq'
  const cookieOptions = { httpOnly: true, secure, sameSite: 'lax', path: '/' }
  const readCookie = (req) =>
    req.headers.cookie
      ?.split(/;\s*/)
      .find((c) => c.startsWith(cookieName + '='))
      ?.slice(cookieName.length + 1)
  const limit = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 25,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: { code: 'RATE_LIMIT', message: 'Too many attempts. Try again in 15 minutes.' } },
  })
  async function identify(req, res, next) {
    const token = readCookie(req)
    if (token && /^[\w-]{43}$/.test(token)) {
      const { rows } = await pool.query(
        `SELECT u.id,u.name,u.email,u.phone,u.role FROM sessions s JOIN users u ON u.id=s.user_id
        WHERE token_hash=$1 AND expires_at>$2 AND NOT u.disabled`,
        [hash(token), now()],
      )
      req.user = rows[0]
    }
    next()
  }
  function roles(...permitted) {
    return async (req, res, next) =>
      identify(req, res, () => {
        if (!req.user) throw new ApiError(401, 'UNAUTHORIZED', 'Sign in to continue.')
        if (permitted.length && !permitted.includes(req.user.role))
          throw new ApiError(403, 'FORBIDDEN', 'You don’t have access to this page.')
        next()
      })
  }
  const session = roles()
  async function issue(client, userId, token, oldToken) {
    const time = now()
    await client.query('DELETE FROM sessions WHERE expires_at <= $1 OR token_hash=$2', [
      time,
      hash(oldToken || ''),
    ])
    await client.query(
      'INSERT INTO sessions(token_hash,user_id,created_at,expires_at) VALUES ($1,$2,$3,$4)',
      [hash(token), userId, time, time + week],
    )
  }
  api.get('/auth/me', identify, (req, res) => res.json({ user: req.user || null }))
  api.post('/auth/signup', limit, async (req, res) => {
    const body = req.body ?? {}
    const email = address(body.email)
    const [name, phone] = personal(body)
    const encoded = await passwordHash(body.password)
    const token = makeToken()
    const user = await transaction(pool, async (client) => {
      const { rows } = await client.query(
        `INSERT INTO users(name,email,phone,password_hash,created_at) VALUES ($1,$2,$3,$4,$5)
        ON CONFLICT(email) DO NOTHING RETURNING ${publicFields}`,
        [name, email, phone, encoded, now()],
      )
      if (!rows.length)
        throw new ApiError(
          409,
          'DUPLICATE_EMAIL',
          'This email is already registered. Sign in or reset your password.',
        )
      await issue(client, rows[0].id, token, readCookie(req))
      return rows[0]
    })
    res
      .cookie(cookieName, token, { ...cookieOptions, maxAge: week })
      .status(201)
      .json({ user })
  })
  api.post('/auth/login', limit, async (req, res) => {
    const { email, password } = req.body ?? {}
    if (typeof password !== 'string' || password.length > 128) invalid('Enter your password.')
    const {
      rows: [match],
    } = await pool.query('SELECT id,password_hash FROM users WHERE email=$1 AND NOT disabled', [
      address(email),
    ])
    const denied = new ApiError(401, 'INVALID_LOGIN', 'Incorrect email or password.')
    if (!(await matches(password, match?.password_hash))) throw denied
    const token = makeToken()
    const user = await transaction(pool, async (client) => {
      const { rows } = await client.query(
        `SELECT ${publicFields} FROM users WHERE id=$1 AND password_hash=$2 AND NOT disabled FOR UPDATE`,
        [match.id, match.password_hash],
      )
      if (!rows[0]) throw denied
      await issue(client, match.id, token, readCookie(req))
      return rows[0]
    })
    res.cookie(cookieName, token, { ...cookieOptions, maxAge: week }).json({ user })
  })
  api.post('/auth/logout', async (req, res) => {
    await pool.query('DELETE FROM sessions WHERE token_hash=$1', [hash(readCookie(req) || '')])
    res.clearCookie(cookieName, cookieOptions).json({ ok: true })
  })
  api.patch('/profile', session, async (req, res) => {
    const [name, phone] = personal(req.body ?? {})
    const { rows } = await pool.query(
      `UPDATE users SET name=$1,phone=$2 WHERE id=$3 RETURNING ${publicFields}`,
      [name, phone, req.user.id],
    )
    res.json({ user: rows[0] })
  })
  api.post('/auth/forgot-password', limit, async (req, res) => {
    const email = address(req.body?.email)
    if (!sendReset)
      throw new ApiError(
        503,
        'MAIL_DISABLED',
        'Password recovery needs an email service. Please contact the site owner.',
      )
    const token = makeToken()
    const saved = await transaction(pool, async (client) => {
      const { rows } = await client.query(
        'SELECT id FROM users WHERE email=$1 AND password_hash IS NOT NULL AND NOT disabled FOR UPDATE',
        [email],
      )
      if (!rows.length) return false
      await client.query('DELETE FROM password_resets WHERE user_id=$1 OR expires_at<=$2', [
        rows[0].id,
        now(),
      ])
      await client.query('INSERT INTO password_resets VALUES ($1,$2,$3)', [
        hash(token),
        rows[0].id,
        now() + 1200000,
      ])
      return true
    })
    // Same HTTP response for unknown addresses and delivery failures.
    res.status(202).json(sendReset.localOnly ? { ok: true, delivery: 'local' } : { ok: true })
    if (saved) {
      try {
        await sendReset({ email, token })
      } catch {
        console.error('Password reset mail failed. Check the mail provider.')
      }
    }
  })
  api.post('/auth/reset-password', limit, async (req, res) => {
    const { token, password } = req.body ?? {}
    const expired = new ApiError(400, 'RESET_EXPIRED', 'This link is invalid or expired. Request a new one.')
    if (typeof token !== 'string' || !/^[\w-]{43}$/.test(token)) throw expired
    const encoded = await passwordHash(password)
    await transaction(pool, async (client) => {
      const { rows } = await client.query(
        `SELECT u.id FROM users u JOIN password_resets r ON r.user_id=u.id
        WHERE r.token_hash=$1 AND NOT u.disabled FOR UPDATE OF u`,
        [hash(token)],
      )
      if (!rows.length) throw expired
      const id = rows[0].id
      const used = await client.query(
        'DELETE FROM password_resets WHERE user_id=$1 AND token_hash=$2 AND expires_at>$3',
        [id, hash(token), now()],
      )
      if (!used.rowCount) throw expired
      await client.query('UPDATE users SET password_hash=$1 WHERE id=$2', [encoded, id])
      await client.query('DELETE FROM sessions WHERE user_id=$1', [id])
    })
    res.clearCookie(cookieName, cookieOptions).json({ ok: true })
  })
  api.get('/favourites', session, async (req, res) => {
    const { rows } = await pool.query('SELECT concert_id FROM favourites WHERE user_id=$1', [req.user.id])
    res.json(rows.map((item) => item.concert_id))
  })
  api.put('/favourites/:id', session, async (req, res) => {
    const { rows } = await pool.query("SELECT id FROM concerts WHERE id=$1 AND status='published'", [
      req.params.id,
    ])
    if (!rows.length) throw new ApiError(404, 'CONCERT_NOT_FOUND', 'Concert unavailable.')
    await pool.query('INSERT INTO favourites(user_id,concert_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [
      req.user.id,
      req.params.id,
    ])
    res.json({ saved: true })
  })
  api.delete('/favourites/:id', session, async (req, res) => {
    await pool.query('DELETE FROM favourites WHERE user_id=$1 AND concert_id=$2', [
      req.user.id,
      req.params.id,
    ])
    res.json({ saved: false })
  })
  return { session, roles, identify }
}
