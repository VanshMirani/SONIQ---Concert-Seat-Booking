import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createServer } from 'vite'
import config from '../vite.config.js'
import { fixture } from './fixture.js'

test('Vite forwards same-origin signup and still rejects a cross-origin write', async (t) => {
  const api = await fixture(t)
  const vite = await createServer({
    configFile: false,
    envFile: false,
    appType: 'custom',
    optimizeDeps: { noDiscovery: true, include: [] },
    server: {
      host: '127.0.0.1',
      port: 0,
      hmr: false,
      proxy: { '/api': { ...config.server.proxy['/api'], target: api.origin } },
    },
  })
  t.after(() => vite.close())
  await vite.listen()
  const base = 'http://127.0.0.1:' + vite.httpServer.address().port
  const signup = (origin) =>
    fetch(base + '/api/auth/signup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', origin },
      body: JSON.stringify({
        name: 'Proxy Visitor',
        email: 'visitor@example.com',
        password: 'Qa1!' + randomUUID(),
      }),
    })
  assert.equal((await signup('https://elsewhere.invalid')).status, 403)
  const result = await signup(base)
  assert.equal(result.status, 201)
  assert.ok(result.headers.get('set-cookie'))
})
