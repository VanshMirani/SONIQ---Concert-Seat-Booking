// Development only. No HTTP listener or mail files. A private Unix socket
// gives the local OS user a way to collect one message from the running app.
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { chmodSync, lstatSync, mkdirSync } from 'node:fs'
import { createConnection, createServer } from 'node:net'
import { join } from 'node:path'
import { createInterface } from 'node:readline/promises'

const origin = 'http://127.0.0.1:5173'
const digest = (value) => createHash('sha256').update(value).digest('hex')

export function checkLocalRecovery(env) {
  // A thrown URL constructor error includes its original input, which can contain credentials.
  const url = URL.parse(env.DATABASE_URL)
  if (!url || !['postgres:', 'postgresql:'].includes(url.protocol))
    throw new Error('Set DATABASE_URL to the local SONIQ database.')
  const host = url.searchParams.get('host') || url.hostname
  if (
    env.RENDER ||
    (env.NODE_ENV && env.NODE_ENV !== 'development') ||
    env.SMTP_URL ||
    env.MAIL_FROM ||
    (env.APP_ORIGIN && env.APP_ORIGIN !== origin) ||
    (!host.startsWith('/') && !['localhost', '127.0.0.1', '[::1]'].includes(host)) ||
    url.searchParams.getAll('host').length > 1 ||
    url.searchParams.has('hostaddr')
  )
    throw new Error(
      'Local recovery requires development mode, a local database, the local Vite origin and no SMTP configuration.',
    )
}

function socketPath(workspace) {
  const uid = process.getuid()
  const dir = join('/tmp', 'soniq-' + uid + '-' + digest(workspace).slice(0, 16))
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const info = lstatSync(dir)
  if (!info.isDirectory() || info.uid !== uid || (info.mode & 0o077) !== 0)
    throw new Error('Unsafe local recovery directory.')
  return join(dir, 'recovery.sock')
}

export async function startInbox(pool, { workspace = process.cwd(), now = Date.now } = {}) {
  const {
    rows: [{ local }],
  } = await pool.query(
    "SELECT inet_server_addr() IS NULL OR inet_server_addr() IN ('127.0.0.1'::inet,'::1'::inet) AS local",
  )
  if (!local) throw new Error('Local recovery refuses a remote database.')
  const messages = new Map()
  function discard(email) {
    clearTimeout(messages.get(email)?.timer)
    messages.delete(email)
  }
  function sendReset({ email, token }) {
    discard(email)
    const timer = setTimeout(() => discard(email), 20 * 60_000).unref()
    messages.set(email, { token, timer })
  }
  sendReset.localOnly = true
  async function take(email) {
    const entry = messages.get(email)
    if (!entry) return ''
    discard(email)
    // A newer request, promotion, reset or expiry can invalidate queued mail.
    const { rowCount } = await pool.query(
      `SELECT 1 FROM password_resets r JOIN users u ON u.id=r.user_id
    WHERE u.email=$1 AND NOT u.disabled AND r.token_hash=$2 AND r.expires_at>$3`,
      [email, digest(entry.token), now()],
    )
    return rowCount ? entry.token : ''
  }
  const path = socketPath(workspace)
  const server = createServer({ allowHalfOpen: true }, (socket) => {
    socket.setTimeout(5000, () => socket.destroy())
    socket.on('error', () => socket.destroy())
    let input = ''
    socket.setEncoding('utf8')
    socket.on('data', (chunk) => {
      input += chunk
      if (input.length > 254) socket.destroy()
    })
    socket.once('end', () => {
      if (!socket.destroyed)
        take(input.trim().toLowerCase())
          .then((value) => socket.end(value))
          .catch(() => socket.destroy())
    })
  })
  await bindInbox(server, path)
  return {
    sendReset,
    close() {
      for (const email of messages.keys()) discard(email)
      return new Promise((resolve) => server.close(resolve))
    },
  }
}

export async function bindInbox(server, path, setMode = chmodSync) {
  server.listen(path)
  // On a bind error this path may belong to another running inbox. Never unlink it.
  await once(server, 'listening')
  try {
    setMode(path, 0o600)
  } catch (error) {
    await new Promise((resolve) => server.close(resolve))
    throw error
  }
}

export async function collectLink(email, workspace = process.cwd()) {
  const socket = createConnection(socketPath(workspace))
  socket.setTimeout(6000, () => socket.destroy(new Error('Local inbox timed out.')))
  socket.end(email.trim())
  let token = ''
  for await (const chunk of socket) token += chunk
  return /^[\w-]{43}$/.test(token) ? origin + '/reset-password#' + token : null
}

if (import.meta.main) {
  if (!process.stdin.isTTY || !process.stdout.isTTY)
    throw new Error('Use a private interactive terminal for recovery.')
  const terminal = createInterface({ input: process.stdin, output: process.stdout })
  try {
    const email = await terminal.question('Local account email: ')
    const link = await collectLink(email)
    process.stdout.write(
      link
        ? 'Open this one-time link privately in your browser.\n' + link + '\n'
        : 'No uncollected link. Request a new one from the local forgot-password form.\n',
    )
  } catch {
    console.error('Local inbox unavailable. Start SONIQ with npm run dev:recovery in this checkout.')
    process.exitCode = 1
  } finally {
    terminal.close()
  }
}
