import { randomUUID } from 'node:crypto'
import { open, rename, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { Writable } from 'node:stream'
import { ApiError } from './api'

export { attachmentFilename } from '../shared/attachments'

export async function saveAttachmentFile(destination: string, download: (consume: (body: ReadableStream<Uint8Array>) => Promise<void>) => Promise<void>): Promise<void> {
  const temporary = join(dirname(destination), `.taskflow-${randomUUID()}.part`)
  let created = false
  try {
    await download(async body => {
      const file = await open(temporary, 'wx', 0o600).catch(() => { throw new ApiError('FILE', '无法在所选位置创建文件。') })
      created = true
      try {
        await body.pipeTo(Writable.toWeb(file.createWriteStream()))
      } catch (error) {
        if ((error as NodeJS.ErrnoException).syscall === 'write') throw new ApiError('FILE', '附件写入失败，请检查磁盘空间及目录权限。')
        throw error
      } finally { await file.close() }
    })
    await rename(temporary, destination).catch(() => { throw new ApiError('FILE', '无法保存附件，请检查目标文件是否被占用及目录权限。') })
    created = false
  } finally {
    if (created) await unlink(temporary)
  }
}
