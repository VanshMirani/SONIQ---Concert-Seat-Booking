import express from 'express'
import helmet from 'helmet'
import { rateLimit } from 'express-rate-limit'
import { ApiError, getConcert, listConcerts, seatMap } from './catalog.js'
import { registerAuth } from './auth.js'
import { registerCommerce } from './box-office.js'
import { registerAdmin } from './admin.js'

export function createApp({
  pool,
  now = Date.now,
  cleanupIntervalMs = 15000,
  gateway = null,
  sendReset = null,
  secure = false,
  origin = null,
  proxy = false,
} = {}) {
  if (!pool) throw new Error('A SQLite database is required.')
  const app = express()
  if (proxy) app.set('trust proxy', 1)
  app.disable('etag')
  app.use(
    helmet({
      strictTransportSecurity: secure ? undefined : false,
      crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
      referrerPolicy: { policy: 'no-referrer' },
      contentSecurityPolicy: {
        directives: {
          'default-src': ["'self'"],
          'object-src': ["'none'"],
          'frame-ancestors': ["'none'"],
          'script-src': ["'self'", 'https://checkout.razorpay.com'],
          'connect-src': ["'self'", 'https://*.razorpay.com'],
          'frame-src': ['https://*.razorpay.com'],
          'img-src': ["'self'", 'data:', 'blob:', 'https://*.razorpay.com'],
          'upgrade-insecure-requests': secure ? [] : null,
        },
      },
    }),
  )
  const api = express.Router()
  app.use('/api', api)
  api.use((req, res, next) => {
    res.set('Cache-Control', 'no-store')
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.path !== '/payments/webhook') {
      const allowed = origin || req.protocol + '://' + req.get('host')
      if ((req.get('origin') && req.get('origin') !== allowed) || req.get('sec-fetch-site') === 'cross-site')
        throw new ApiError(403, 'ORIGIN', 'Cross-site request blocked.')
      if (req.get('content-length') > 0 && !req.is('application/json'))
        throw new ApiError(415, 'JSON_ONLY', 'Send a JSON request.')
    }
    next()
  })
  api.get('/health', async (req, res) => {
    await pool.query('SELECT 1')
    res.json({ status: 'ok', serverTime: now() })
  })
  api.use(
    rateLimit({
      limit: 360,
      windowMs: 60000,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      message: { error: { code: 'RATE_LIMIT', message: 'Too many requests. Please wait a minute.' } },
    }),
  )
  api.use('/admin/concerts', express.json({ limit: '6mb' }))
  api.use(
    express.json({
      limit: '256kb',
      verify(req, res, buffer) {
        if (req.path === '/payments/webhook') req.rawBody = buffer
      },
    }),
  )
  const auth = registerAuth(api, { pool, now, sendReset, secure })
  api.get('/concerts', async (req, res) => res.json(await listConcerts(pool, now())))
  api.get('/concerts/:id', async (req, res) => res.json(await getConcert(pool, now(), req.params.id)))
  api.get('/concerts/:id/seats', auth.identify, async (req, res) =>
    res.json(await seatMap(pool, now(), req.params.id, req.user?.id)),
  )
  registerAdmin(api, { pool, now, ...auth })
  const stop = registerCommerce(api, { pool, now, cleanupIntervalMs, gateway, ...auth })
  app.locals.close = () => stop?.()
  app.locals.pool = pool
  api.use(() => {
    throw new ApiError(404, 'NOT_FOUND', 'Unknown API endpoint.')
  })
  api.use((error, req, res, next) => {
    if (res.headersSent) return next(error)
    if (error instanceof ApiError)
      return res.status(error.status).json({ error: { code: error.code, message: error.message } })
    if (error.status >= 400 && error.status < 500)
      return res
        .status(error.status)
        .json({ error: { code: 'BAD_REQUEST', message: 'Please check the request format and size.' } })
    if (error.code === 'ERR_SQLITE_ERROR' && [5, 6].includes(error.errcode & 255))
      return res
        .status(409)
        .json({ error: { code: 'BUSY', message: 'Inventory changed. Please try again.' } })
    // Never serialize database errors or SDK payloads to clients or logs.
    console.error('SONIQ request failed', req.method, req.route?.path, error.code || error.name)
    res.status(500).json({ error: { code: 'INTERNAL', message: 'Something went wrong. Please try again.' } })
  })
  return app
}
