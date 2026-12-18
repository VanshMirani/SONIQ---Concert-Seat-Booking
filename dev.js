import { createServer } from 'vite'
import './server/index.js'

const vite = await createServer()
await vite.listen()
vite.printUrls()
