import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { resolve } from 'node:path'

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [react()],
  base: '/cycload/',
  build: { rollupOptions: { input: { main: resolve('index.html'), admin: resolve('admin/index.html') } } },
})
