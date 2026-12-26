// Use an explicitly supplied test service, or start a private cluster using
// installed PostgreSQL binaries. Never fall back to the application database.
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'

function temporaryPostgres() {
  const root = mkdtempSync('/tmp/soniq-tests-')
  const data = join(root, 'pgdata')
  let started = false
  function close() {
    if (started) execFileSync('pg_ctl', ['-D', data, '-m', 'fast', '-w', 'stop'])
    rmSync(root, { recursive: true, force: true })
  }
  try {
    execFileSync('initdb', [
      '-D',
      data,
      '-U',
      'soniq_test',
      '--auth-local=trust',
      '--auth-host=reject',
      '--no-sync',
      '--no-locale',
      '--encoding=UTF8',
    ])
    // A short, private Unix socket path avoids collisions with a developer's
    // own server, and no TCP port is exposed even while testing.
    const flags = `-F -k ${root} -p 5432 -c listen_addresses='' -c shared_buffers=16MB -c max_connections=40`
    execFileSync('pg_ctl', ['-D', data, '-l', join(root, 'postgres.log'), '-o', flags, '-w', 'start'])
    started = true
    return { url: 'postgresql://soniq_test@localhost:5432/postgres?host=' + root, close }
  } catch (error) {
    close()
    if (error.code === 'ENOENT') {
      throw new Error('Set TEST_DATABASE_URL or put PostgreSQL initdb and pg_ctl on PATH.')
    }
    throw error
  }
}

const { TEST_DATABASE_URL, DATABASE_URL } = process.env
if (TEST_DATABASE_URL && TEST_DATABASE_URL === DATABASE_URL) {
  throw new Error('TEST_DATABASE_URL must identify a separate test database.')
}
const cluster = TEST_DATABASE_URL ? null : temporaryPostgres()
try {
  const args = process.argv.slice(2)
  const files = args.some((arg) => arg.endsWith('.test.js'))
    ? []
    : readdirSync('test')
        .filter((name) => name.endsWith('.test.js'))
        .map((name) => join('test', name))
  const suites =
    args[0] === '--browser'
      ? ['customer', 'admin', 'ticket', 'gateway'].map((name) => ['scripts/' + name + '-browser.js'])
      : args[0] === '--screenshots'
        ? [['scripts/ticket-browser.js', '--screenshots']]
        : args[0] === '--demo'
          ? [['scripts/record-demo.js']]
          : [['--test', '--test-concurrency=1', ...args, ...files]]
  for (const script of suites) {
    const child = spawn(process.execPath, script, {
      stdio: 'inherit',
      env: {
        ...process.env,
        NODE_ENV: 'test',
        TEST_DATABASE_URL: TEST_DATABASE_URL || cluster.url,
        DATABASE_URL: '',
        RAZORPAY_KEY_ID: '',
        RAZORPAY_KEY_SECRET: '',
        RAZORPAY_WEBHOOK_SECRET: '',
        SMTP_URL: '',
      },
    })
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => child.kill(signal))
    const [code] = await once(child, 'exit')
    process.exitCode = code ?? 1
    if (process.exitCode) break
  }
} finally {
  cluster?.close()
}
