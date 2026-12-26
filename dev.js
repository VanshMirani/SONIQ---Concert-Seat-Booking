import { createServer } from 'vite'
import { startServer } from './server/index.js'

let openInbox
if (process.argv.includes('--local-recovery')) {
  const recovery = await import('./scripts/local-recovery.js')
  recovery.checkLocalRecovery(process.env)
  openInbox = recovery.startInbox
}
await startServer({ openInbox, createFrontend: createServer })
if (openInbox)
  console.log('Local password recovery is on. Use npm run recovery:link in another private terminal.')
