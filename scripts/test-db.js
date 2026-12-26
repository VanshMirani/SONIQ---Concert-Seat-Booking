// Individual fixtures create their own temporary SQLite databases.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'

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
      SQLITE_PATH: ':memory:',
      RAZORPAY_KEY_ID: '',
      RAZORPAY_KEY_SECRET: '',
      RAZORPAY_WEBHOOK_SECRET: '',
      SMTP_URL: '',
      MAIL_FROM: '',
    },
  })
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => child.kill(signal))
  const [code] = await once(child, 'exit')
  process.exitCode = code ?? 1
  if (process.exitCode) break
}
