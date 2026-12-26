import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Express compares the request origin and host before handling writes.
// Vite's string shortcut rewrites the Host header to the API port.
const proxy = {
  '/api': { target: 'http://127.0.0.1:' + (process.env.PORT || 3001), changeOrigin: false },
}

export default defineConfig({
  plugins: [react()],
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.endsWith('/three/build/three.core.js')) return 'three-core'
        },
      },
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy,
    fs: { deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/data/**', '**/*.sqlite*'] },
  },
  preview: { host: '127.0.0.1', proxy },
})
