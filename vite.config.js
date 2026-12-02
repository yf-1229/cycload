import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { resolve } from 'node:path'

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [react()],
  base: '/',
  build: { assetsInlineLimit: 0, rollupOptions: { input: { main: resolve('index.html'), en: resolve('en/index.html'), admin: resolve('admin/index.html'), trial: resolve('trial/index.html') } } },
})