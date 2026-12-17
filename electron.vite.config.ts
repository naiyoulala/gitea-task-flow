import { defineConfig } from 'electron-vite'
import vue from '@vitejs/plugin-vue'
import { pdfPreviewAssets } from './scripts/pdf-preview-assets'

export default defineConfig({
  main: { build: { externalizeDeps: false, license: { fileName: 'main-licenses.md' } } },
  preload: {},
  renderer: {
    build: { license: { fileName: 'renderer-licenses.md' } },
    plugins: [vue(), pdfPreviewAssets()],
    define: { __WEB_APP__: 'false' }
  }
})
