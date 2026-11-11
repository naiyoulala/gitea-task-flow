import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { resolve } from 'node:path'
import { devApi } from './src/web/dev-api'

export default defineConfig({
  root: resolve(__dirname, 'src/renderer'),
  plugins: [vue(), devApi()],
  define: { __WEB_DEV__: 'true' },
  server: { host: '127.0.0.1', port: 51173, strictPort: true },
  clearScreen: false
})
