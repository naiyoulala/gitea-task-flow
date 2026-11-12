import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'

const moduleUrl = pathToFileURL(resolve('scripts/patch-element-plus.mjs')).href
const { patchElementPlus } = await import(/* @vite-ignore */ moduleUrl) as { patchElementPlus: (directory: string) => Promise<void> }
const files = ['es/components/input/src/input.vue_vue_type_script_setup_true_lang.mjs', 'lib/components/input/src/input.vue_vue_type_script_setup_true_lang.js']
const original = 'nextTick(() => {\n  textarea.value.offsetHeight;\n  textareaCalcStyle.value = textareaStyle;\n});'
const directories: string[] = []
afterEach(async () => { for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true }) })
async function fixture(version = '2.14.8'): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'taskflow-textarea-patch-')); directories.push(directory)
  await writeFile(join(directory, 'package.json'), JSON.stringify({ name: 'element-plus', version }))
  for (const file of files) { await mkdir(dirname(join(directory, file)), { recursive: true }); await writeFile(join(directory, file), original) }
  return directory
}
describe('Element Plus 文本框销毁补丁', () => {
  it('重复安装幂等，ESM 和 CJS 均跳过已销毁节点且保留正常高度更新', async () => {
    const directory = await fixture()
    await patchElementPlus(directory)
    const first = await Promise.all(files.map(file => readFile(join(directory, file), 'utf8')))
    await patchElementPlus(directory)
    expect(await Promise.all(files.map(file => readFile(join(directory, file), 'utf8')))).toEqual(first)
    for (const source of first) {
      const callbacks: Array<() => void> = []
      const textarea: { value: { offsetHeight: number } | null } = { value: null }
      const style = { value: 'previous' }
      new Function('nextTick', 'textarea', 'textareaCalcStyle', 'textareaStyle', source)((fn: () => void) => callbacks.push(fn), textarea, style, 'resized')
      expect(() => callbacks[0]()).not.toThrow()
      expect(style.value).toBe('previous')
      textarea.value = { offsetHeight: 60 }; callbacks[0]()
      expect(style.value).toBe('resized')
    }
  })
  it('依赖升级时明确失败，不修改未知版本', async () => {
    const directory = await fixture('2.15.0')
    await expect(patchElementPlus(directory)).rejects.toThrow('review the patch')
    expect(await readFile(join(directory, files[0]), 'utf8')).toBe(original)
  })
  it('任一入口与预期不符时，两份文件均不修改', async () => {
    const directory = await fixture()
    await writeFile(join(directory, files[1]), 'different source')
    await expect(patchElementPlus(directory)).rejects.toThrow('source mismatch')
    expect(await readFile(join(directory, files[0]), 'utf8')).toBe(original)
  })
})
