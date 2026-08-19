import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { tanstackRouter } from '@tanstack/router-plugin/vite'

export default defineConfig({
  plugins: [
    tanstackRouter({
      target: 'react',
      autoCodeSplitting: true,
    }),
    react(),
    tailwindcss(),
  ],
  server: {
    proxy: {
      '/agent': 'http://localhost:3000',
      '/ask': 'http://localhost:3000',
      '/complete': 'http://localhost:3000',
      '/health': 'http://localhost:3000',
      '/improve': 'http://localhost:3000',
      '/ingest': 'http://localhost:3000',
      '/sources': 'http://localhost:3000',
      '/upload': 'http://localhost:3000',
    },
  },
})
