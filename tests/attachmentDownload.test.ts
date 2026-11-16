import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { attachmentFilename, saveAttachmentFile } from '../src/main/attachmentDownload'

let directory: string
beforeEach(async () => { directory = await mkdtemp(join(tmpdir(), 'taskflow-download-')) })
afterEach(async () => { await rm(directory, { recursive: true, force: true }) })

it('默认文件名仅取附件名称，并处理保留名称', () => {
  expect(attachmentFilename('fsu-日志.zip')).toBe('fsu-日志.zip')
  expect(attachmentFilename('..\\sub/file.zip')).toBe('file.zip')
  expect(attachmentFilename('NUL.txt')).toBe('_NUL.txt')
  expect(attachmentFilename('..')).toBe('附件')
})

it.each([new Uint8Array([0, 255, 128]), new Uint8Array()])('完整接收后替换目标，允许空附件', async bytes => {
  const path = join(directory, 'archive.zip')
  await writeFile(path, 'original')
  await saveAttachmentFile(path, consume => consume(new Blob([bytes]).stream()))
  expect(await readFile(path)).toEqual(Buffer.from(bytes))
  expect(await readdir(directory)).toEqual(['archive.zip'])
})

it('传输中断时保留原文件并清理临时文件', async () => {
  const path = join(directory, 'archive.zip')
  await writeFile(path, 'original')
  const stream = new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(new Uint8Array([1])) },
    pull(controller) { controller.error(new Error('连接中断')) }
  })
  await expect(saveAttachmentFile(path, consume => consume(stream))).rejects.toThrow('连接中断')
  expect(await readFile(path, 'utf8')).toBe('original')
  expect(await readdir(directory)).toEqual(['archive.zip'])
})
