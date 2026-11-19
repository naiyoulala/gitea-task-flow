import { describe, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, rmdir, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { connection, repository, issue } from './fixtures'
import { McpAccess } from '../src/main/mcp/access'
import { TransferFiles } from '../src/main/mcp/files'
import { GiteaClient, requestLifetime } from '../src/main/api'
import { clientConfig } from '../src/main/mcp/clientConfig'
import { paginate } from '../src/main/mcp/tools'

describe('个人 MCP 授权', () => {
  it('重启后仅允许原账号恢复密钥，撤销后移除密文并停止复制', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'taskflow-mcp-copy-'))
    let identity = { baseUrl: connection.baseUrl, user: issue.user, generation: 1, repositories: [repository] }
    const sealed = new Map<string, string>()
    const protection = {
      async encrypt(secret: string) { sealed.set('test-ciphertext', secret); return 'test-ciphertext' },
      async decrypt(ciphertext: string) { return sealed.get(ciphertext)! }
    }
    const open = () => new McpAccess(directory, () => identity, () => {}, protection)
    const file = join(directory, 'mcp.json')
    try {
      const key = await open().issue()
      const disk = await readFile(file, 'utf8')
      expect(JSON.parse(disk).grant.encryptedKey).toBe('test-ciphertext')
      expect(disk.includes(key)).toBe(false)
      const restored = open()
      await restored.load()
      identity = { ...identity, user: { ...issue.user, id: issue.user.id + 1 } }
      await expect(restored.keyForConfig()).rejects.toMatchObject({ code: 'AUTH' })
      identity = { ...identity, user: issue.user }
      expect(await restored.keyForConfig() === key).toBe(true)
      await restored.revoke()
      expect(JSON.parse(await readFile(file, 'utf8')).grant).toBeUndefined()
      await expect(restored.keyForConfig()).rejects.toMatchObject({ code: 'AUTH' })
    } finally { await unlink(file); await rmdir(directory) }
  })
  it('轮换中止正在运行的 Gitea 请求，账号和仓库 ID 决定重启后授权范围', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'taskflow-mcp-test-'))
    const identity = { baseUrl: connection.baseUrl, user: issue.user, generation: 3, repositories: [repository] }
    const clear = vi.fn()
    const access = new McpAccess(directory, () => identity, clear)
    try {
      const first = await access.issue()
      expect(await access.keyForConfig()).toBe(first)
      const lease = access.authenticate('Bearer ' + first)!
      const fetcher: typeof fetch = async (_, init) => new Promise((_, reject) => init!.signal!.addEventListener('abort', () => reject(new Error('cancelled')), { once: true }))
      const client = new GiteaClient(connection, fetcher)
      const pending = requestLifetime.run(lease.signal, () => client.user())
      const assertion = expect(pending).rejects.toMatchObject({ code: 'CANCELLED' })
      const second = await access.issue()
      await assertion
      expect(lease.signal.aborted).toBe(true)
      expect(access.authenticate('Bearer ' + first)).toBeUndefined()
      const restored = new McpAccess(directory, () => identity, clear)
      await restored.load()
      await expect(restored.keyForConfig()).rejects.toMatchObject({ code: 'KEY_UNAVAILABLE' })
      expect(restored.authenticate('Bearer ' + second)?.identity.user.id).toBe(issue.user.id)
      identity.repositories = [{ ...repository, id: repository.id + 100 }]
      expect(restored.authenticate('Bearer ' + second)).toBeUndefined()
      identity.repositories = [repository]
      identity.user = { ...issue.user, id: issue.user.id + 1 }
      expect(restored.authenticate('Bearer ' + second)).toBeUndefined()
      await access.revoke()
      expect(clear).toHaveBeenCalledTimes(3)
    } finally { await unlink(join(directory, 'mcp.json')); await rmdir(directory) }
  })
})

describe('MCP 文件传输', () => {
  it('允许重传相同分块，拒绝间隙、跨身份、跨仓库和过期句柄', () => {
    const files = new TransferFiles()
    try {
      const part = { name: 'sample', mimeType: 'text/plain', size: 4, offset: 0, base64: 'YWI=' }
      const first = files.put('key', 'a', part)
      expect(files.put('key', 'a', { ...part, fileId: first.fileId })).toEqual(first)
      expect(() => files.upload('key', 'a', first.fileId)).toThrow('传完')
      expect(() => files.put('key', 'a', { ...part, base64: 'ZA==', offset: 3, fileId: first.fileId })).toThrow('不匹配')
      expect(() => files.put('key', 'a', { ...part, base64: 'YQ==', offset: 1, fileId: first.fileId })).toThrow('不同')
      expect(() => files.upload('other', 'a', first.fileId)).toThrow('句柄')
      expect(() => files.upload('key', 'b', first.fileId)).toThrow('句柄')
      files.put('key', 'a', { ...part, base64: 'Y2Q=', offset: 2, fileId: first.fileId })
      expect(files.upload('key', 'a', first.fileId).base64).toBe('YWJjZA==')
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 600001)
      expect(() => files.upload('key', 'a', first.fileId)).toThrow('句柄')
    } finally { vi.restoreAllMocks(); files.close() }
  })
  it('多仓库导出文件的后续分块要求仍有全部来源仓库权限', async () => {
    const files = new TransferFiles()
    try {
      const stream = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(Buffer.from('test')); controller.close() } })
      const { fileId } = await files.receive('key', 'a', 'test.jpg', 'image/jpeg', 4, stream, new AbortController().signal, ['a', 'b'])
      expect(() => files.read('key', 'a', fileId, 0, ['a'])).toThrow('授权已变更')
      expect(files.read('key', 'a', fileId, 0, ['a', 'b'])).toMatchObject({ base64: 'dGVzdA==', complete: true })
      expect(() => files.read('key', 'a', fileId, 0, ['a', 'b'])).toThrow('句柄')
    } finally { files.close() }
  })
})

it('分页游标只适用于相同的查询和完整结果', () => {
  const page = paginate([1, 2], { limit: 1 }, 'one')
  const args = { limit: 1, cursor: page.nextCursor! }
  expect(paginate([1, 2], args, 'one').items).toEqual([2])
  expect(() => paginate([1, 3], args, 'one')).toThrow('游标')
  expect(() => paginate([1, 2], args, 'two')).toThrow('游标')
})

it('为 Codex 生成 TOML，为 JSON 客户端保留 mcpServers', () => {
  const endpoint = 'http://127.0.0.1:61133/mcp'
  expect(clientConfig('codex', endpoint, 'sample')).toContain('http_headers = { Authorization = "Bearer sample" }')
  expect(JSON.parse(clientConfig('json', endpoint, 'sample')).mcpServers['gitea-task-flow']).toMatchObject({ url: endpoint, headers: { Authorization: 'Bearer sample' } })
})
