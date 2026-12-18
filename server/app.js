import { createHash, randomBytes } from 'node:crypto'
import express from 'express'
import { openDatabase, transaction } from './database.js'
import { ApiError, getConcert, listConcerts, seatMap } from './catalog.js'
import { createBoxOffice } from './box-office.js'

const hash = (token) => createHash('sha256').update(token).digest('hex')

export function createApp({ dbPath, now = Date.now, cleanupIntervalMs = 15000 } = {}) {
  const app = express()
  const db = openDatabase(dbPath)
  const tickets = createBoxOffice(db, now)
  tickets.sweep()
  const timer =
    cleanupIntervalMs > 0
      ? setInterval(() => {
          try {
            tickets.sweep()
          } catch (error) {
            console.error('Could not clean up expired holds. Retrying on next sweep.', error)
          }
        }, cleanupIntervalMs).unref()
      : null
  app.locals.db = db
  app.locals.close = () => {
    clearInterval(timer)
    db.close()
  }

  const api = express.Router()
  app.disable('x-powered-by')
  app.disable('etag')
  app.use('/api', api)
  api.use((req, res, next) => {
    res.set('Cache-Control', 'no-store')
    next()
  })
  api.use(express.json({ limit: '8kb' }))

  function session(req, res, next) {
    const token = /^Bearer ([a-zA-Z0-9_-]{43})$/i.exec(req.get('Authorization'))?.[1]
    const user =
      token &&
      db
        .prepare(
          `
      SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`,
        )
        .get(hash(token))
    if (!user) throw new ApiError(401, 'UNAUTHORIZED', 'Please select a demo user.')
    req.user = user
    next()
  }

  api.get('/health', (req, res) => {
    db.prepare('SELECT 1').get()
    res.json({ status: 'ok', serverTime: now() })
  })
  api.get('/users', (req, res) => {
    res.json(db.prepare('SELECT * FROM users ORDER BY id').all())
  })
  api.post('/demo-session', (req, res) => {
    const userId = req.body?.userId
    if (!Number.isSafeInteger(userId)) throw new ApiError(400, 'INVALID_USER', 'Select a valid demo user.')
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId)
    if (!user) throw new ApiError(404, 'USER_NOT_FOUND', 'Demo user not found.')
    const token = randomBytes(32).toString('base64url')
    db.prepare('INSERT INTO sessions (token_hash, user_id, created_at) VALUES (?, ?, ?)').run(
      hash(token),
      userId,
      now(),
    )
    res.status(201).json({ token, user })
  })

  api.get('/concerts', (req, res) => res.json(listConcerts(db, now())))
  api.get('/concerts/:id', (req, res) => res.json(getConcert(db, now(), req.params.id)))
  api.get('/concerts/:id/seats', session, (req, res) => {
    res.json(transaction(db, false, () => seatMap(db, now(), req.params.id, req.user.id)))
  })

  api.post('/holds', session, (req, res) => {
    res.status(201).json(tickets.reserve(req.user, req.body ?? {}))
  })
  api.get('/holds/:id', session, (req, res) => res.json(tickets.hold(req.user, req.params.id)))
  api.delete('/holds/:id', session, (req, res) => res.json(tickets.cancel(req.user, req.params.id)))
  api.post('/payments/confirm', session, (req, res) => res.json(tickets.confirm(req.user, req.body ?? {})))
  api.get('/bookings', session, (req, res) => res.json(tickets.history(req.user)))
  api.get('/bookings/:id', session, (req, res) => res.json(tickets.booking(req.user, req.params.id)))

  api.use(() => {
    throw new ApiError(404, 'NOT_FOUND', 'Unknown API endpoint.')
  })
  api.use((error, req, res, next) => {
    if (error instanceof ApiError) {
      return res.status(error.status).json({ error: { code: error.code, message: error.message } })
    }
    if (error.status >= 400 && error.status < 500) {
      return res
        .status(error.status)
        .json({ error: { code: 'BAD_REQUEST', message: 'Please check the request format and size.' } })
    }
    if (error.errcode === 5) {
      return res
        .status(503)
        .json({ error: { code: 'BUSY', message: 'The box office is busy. Please try again.' } })
    }
    console.error(error)
    return res
      .status(500)
      .json({ error: { code: 'INTERNAL', message: 'Something went wrong. Please try again.' } })
  })
  return app
}
