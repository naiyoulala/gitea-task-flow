import { defineConfig } from 'electron-vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  main: { build: { externalizeDeps: false } },
  preload: {},
  renderer: { plugins: [vue()], define: { __WEB_APP__: 'false' } }
})
