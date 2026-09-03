import { fileURLToPath } from 'node:url'

import { tanstackRouter } from '@tanstack/router-plugin/vite'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

/** Express 服务端（src/server.ts）挂载的所有路由前缀，开发时统一代理过去 */
const API_PREFIXES = [
  '/agent',
  '/api',
  '/ask',
  '/complete',
  '/health',
  '/improve',
  '/ingest',
  '/lint',
  '/memories',
  '/proposals',
  '/sources',
  '/trajectories',
  '/upload',
] as const

const SERVER_ORIGIN = 'http://localhost:3000'

export default defineConfig({
  plugins: [
    tanstackRouter({ target: 'react', autoCodeSplitting: true }),
    react(),
    tailwindcss(),
  ],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    port: 5173,
    proxy: Object.fromEntries(API_PREFIXES.map((p) => [p, SERVER_ORIGIN])),
  },
})
