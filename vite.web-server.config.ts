import { defineConfig } from 'vite'

export default defineConfig({
  publicDir: false,
  build: {
    ssr: 'src/web/server.ts',
    license: { fileName: 'server-licenses.md' },
    target: 'node22',
    outDir: 'out/web',
    emptyOutDir: false,
    rolldownOptions: { output: { entryFileNames: 'server.mjs' } }
  }
})
