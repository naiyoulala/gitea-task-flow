import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { resolve } from 'node:path'
import { readFile } from 'node:fs/promises'
import { createWebApi } from './src/web/http-api'
import { pdfPreviewAssets } from './scripts/pdf-preview-assets'

export default defineConfig({
  root: resolve(__dirname, 'src/renderer'),
  plugins: [vue(), pdfPreviewAssets(), {
    name: 'taskflow-web-api',
    async generateBundle() {
      for (const fileName of ['LICENSE', 'THIRD_PARTY_NOTICES.md']) {
        this.emitFile({ type: 'asset', fileName, source: await readFile(resolve(__dirname, fileName)) })
      }
    },
    configureServer(server) {
      const api = createWebApi({ allowedUrls: [], development: true })
      server.httpServer?.once('close', () => api.close())
      server.middlewares.use('/__taskflow', (request, response) => { void api.handle(request, response) })
    }
  }],
  build: {
    outDir: resolve(__dirname, 'out/web/public'),
    emptyOutDir: true,
    license: { fileName: 'renderer-licenses.md' }
  },
  define: { __WEB_APP__: 'true' },
  server: { host: '127.0.0.1', port: 51173, strictPort: true },
  clearScreen: false
})
