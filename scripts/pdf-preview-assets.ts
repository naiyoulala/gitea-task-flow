import { readFile, readdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { createRequire } from 'node:module'
import { normalizePath, type Plugin } from 'vite'

// PDF.js requests CMaps and image decoders by their original filenames.
export function pdfPreviewAssets(): Plugin {
  const root = dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'))
  return {
    name: 'local-pdf-preview-assets',
    config(_config, { command }) {
      const path = command === 'serve' ? '/@fs/' + normalizePath(root) + '/' : './pdf-assets/'
      return { define: { __PDF_ASSETS__: JSON.stringify(path) } }
    },
    async generateBundle() {
      for (const dir of ['cmaps', 'standard_fonts', 'iccs', 'wasm']) {
        await Promise.all((await readdir(join(root, dir))).map(async name => {
          if (dir === 'wasm' && !name.endsWith('_nowasm_fallback.js') && !name.startsWith('LICENSE')) return
          this.emitFile({ type: 'asset', fileName: 'pdf-assets/' + dir + '/' + name, source: await readFile(join(root, dir, name)) })
        }))
      }
    }
  }
}
