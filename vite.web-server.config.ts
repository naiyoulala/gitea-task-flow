import { defineConfig } from 'vite'

export default defineConfig({
  publicDir: false,
  build: {
    ssr: 'src/web/server.ts',
    target: 'node22',
    outDir: 'out/web',
    emptyOutDir: false,
    rolldownOptions: { output: { entryFileNames: 'server.mjs' } }
  }
})
