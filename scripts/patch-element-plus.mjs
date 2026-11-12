import { readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { join, resolve } from 'node:path'

// Element Plus 2.14.8 queues a second nextTick while sizing an autosize textarea.
// Switching work items after clearing a comment can unmount the input in between.
// Keep the fix at the callback itself so every unmount path is safe. Remove this
// patch and the version pin after verifying an upstream fix on dependency upgrade.
const files = [
  'es/components/input/src/input.vue_vue_type_script_setup_true_lang.mjs',
  'lib/components/input/src/input.vue_vue_type_script_setup_true_lang.js'
]
const original = 'textarea.value.offsetHeight;'
const patched = 'if (!textarea.value) return; textarea.value.offsetHeight;'

export async function patchElementPlus(directory) {
  const metadata = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'))
  if (metadata.name !== 'element-plus' || metadata.version !== '2.14.8') throw new Error('Element Plus textarea patch requires version 2.14.8; review the patch before upgrading.')
  // Validate both entrypoints before writing either one. Never silently skip a changed source.
  const updates = await Promise.all(files.map(async file => {
    const path = join(directory, file), source = await readFile(path, 'utf8')
    if (source.split(original).length !== 2 || !source.includes('textareaCalcStyle.value = textareaStyle;')) throw new Error(`Element Plus textarea patch source mismatch: ${file}`)
    return { path, source, next: source.includes(patched) ? source : source.replace(original, patched) }
  }))
  for (const { path, source, next } of updates) if (next !== source) await writeFile(path, next, 'utf8')
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  await patchElementPlus(fileURLToPath(new URL('../node_modules/element-plus/', import.meta.url)))
  console.log('Applied Element Plus textarea unmount guard (2.14.8).')
}
