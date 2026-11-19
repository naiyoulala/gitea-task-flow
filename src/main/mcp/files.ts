import { randomUUID } from 'node:crypto'
import { ApiError } from '../api'

export const chunkBytes = 256 * 1024
export const fileBytes = 64 * 1024 * 1024
type Entry = { scope: string; repo: string; requiredRepos: string[]; name: string; mimeType: string; bytes: Buffer; offset: number; expires: number; mode: 'upload' | 'download' }
export class TransferFiles {
  private entries = new Map<string, Entry>()
  private timer = setInterval(() => this.sweep(), 60000).unref()
  clear() { this.entries.clear() }
  close() { clearInterval(this.timer); this.clear() }
  private sweep() { for (const [id, entry] of this.entries) if (entry.expires <= Date.now()) this.entries.delete(id) }
  private create(scope: string, repo: string, name: string, mimeType: string, size: number, mode: Entry['mode']) {
    this.sweep()
    const used = [...this.entries.values()].reduce((sum, item) => sum + item.bytes.length, 0)
    if (!Number.isSafeInteger(size) || size < 0 || size > fileBytes || used + size > 2 * fileBytes || this.entries.size >= 64)
      throw new ApiError('FILE_LIMIT', '文件上限为 64 MiB，或临时传输空间已满。')
    const id = randomUUID()
    this.entries.set(id, { scope, repo, requiredRepos: [repo], name, mimeType, bytes: Buffer.alloc(size), offset: 0, mode, expires: Date.now() + 600000 })
    return id
  }
  private entry(scope: string, repo: string, id: string, mode: Entry['mode']) {
    const entry = this.entries.get(id)
    if (!entry || entry.scope !== scope || entry.repo !== repo || entry.mode !== mode || entry.expires <= Date.now())
      throw new ApiError('FILE_HANDLE', '文件句柄已失效或不属于此仓库。')
    entry.expires = Date.now() + 600000
    return entry
  }
  put(scope: string, repo: string, input: { fileId?: string; name: string; mimeType: string; size: number; offset: number; base64: string }) {
    const bytes = Buffer.from(input.base64, 'base64')
    if (bytes.length > chunkBytes || bytes.toString('base64') !== input.base64 || input.offset + bytes.length > input.size || (!input.fileId && input.offset !== 0))
      throw new ApiError('VALIDATION', '分块编码、大小或起始位置无效。')
    const fileId = input.fileId || this.create(scope, repo, input.name, input.mimeType, input.size, 'upload')
    const entry = this.entry(scope, repo, fileId, 'upload')
    if (entry.bytes.length !== input.size || entry.name !== input.name || entry.mimeType !== input.mimeType || input.offset > entry.offset)
      throw new ApiError('VALIDATION', '续传参数与原文件不匹配。')
    if (input.offset < entry.offset) {
      if (input.offset + bytes.length > entry.offset || !entry.bytes.subarray(input.offset, input.offset + bytes.length).equals(bytes))
        throw new ApiError('CONFLICT', '重传内容与已收到的分块不同。')
    } else { bytes.copy(entry.bytes, entry.offset); entry.offset += bytes.length }
    return { fileId, nextOffset: entry.offset, complete: entry.offset === input.size }
  }
  upload(scope: string, repo: string, id: string) {
    const entry = this.entry(scope, repo, id, 'upload')
    if (entry.offset !== entry.bytes.length) throw new ApiError('INCOMPLETE', '请先传完所有分块。')
    return { name: entry.name, mimeType: entry.mimeType, base64: entry.bytes.toString('base64') }
  }
  drop(id: string) { this.entries.delete(id) }
  preview(scope: string, repo: string, id: string) {
    return this.entry(scope, repo, id, 'download').bytes.subarray(0, chunkBytes)
  }
  async receive(scope: string, repo: string, name: string, mimeType: string, size: number, stream: ReadableStream<Uint8Array>, signal: AbortSignal, requiredRepos = [repo]) {
    const fileId = this.create(scope, repo, name, mimeType, size, 'download')
    const entry = this.entry(scope, repo, fileId, 'download')
    entry.requiredRepos = requiredRepos
    const reader = stream.getReader()
    try {
      while (true) {
        signal.throwIfAborted()
        const { done, value } = await reader.read()
        if (done) break
        if (entry.offset + value.length > size) throw new ApiError('FORMAT', '文件大小与附件信息不一致。')
        entry.bytes.set(value, entry.offset)
        entry.offset += value.length
      }
      if (entry.offset !== size) throw new ApiError('INCOMPLETE', '文件传输不完整。')
      return { fileId, name, mimeType, size }
    } catch (error) { this.drop(fileId); await reader.cancel().catch(() => {}); throw error }
    finally { reader.releaseLock() }
  }
  read(scope: string, repo: string, id: string, offset: number, allowedRepos: string[]) {
    const entry = this.entry(scope, repo, id, 'download')
    if (entry.requiredRepos.some(name => !allowedRepos.includes(name))) throw new ApiError('FORBIDDEN', '文件来源仓库的授权已变更。')
    if (offset > entry.bytes.length) throw new ApiError('VALIDATION', '偏移量超出文件大小。')
    const chunk = entry.bytes.subarray(offset, offset + chunkBytes)
    const nextOffset = offset + chunk.length, complete = nextOffset === entry.bytes.length
    const result = { fileId: id, offset, nextOffset, complete, base64: chunk.toString('base64') }
    if (complete) this.drop(id)
    return result
  }
}
