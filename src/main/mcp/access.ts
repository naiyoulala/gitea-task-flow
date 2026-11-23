import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { WorkspaceIdentity } from '../operations'
import { ApiError } from '../api'

interface Grant { digest: string; encryptedKey?: string; baseUrl: string; userId: number; repositories: { id: number; name: string }[] }
export interface KeyProtection {
  encrypt(secret: string): Promise<string | undefined>
  decrypt(ciphertext: string): Promise<string>
}
interface Settings { address?: string; port?: number; grant?: Grant }

export class McpAccess {
  private settings: Settings = {}
  private lifetime = new AbortController()
  private sessionKey?: string
  private pending = Promise.resolve()
  constructor(private directory: string, private current: () => WorkspaceIdentity | undefined, private clearFiles: () => void, private protection?: KeyProtection) {}

  async load() {
    try { this.settings = JSON.parse(await readFile(join(this.directory, 'mcp.json'), 'utf8')) || {} }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new ApiError('CONFIG', '无法读取 MCP 配置。') }
  }
  private persist() {
    const value = JSON.stringify(this.settings)
    const file = join(this.directory, 'mcp.json')
    const write = this.pending.then(async () => {
      await mkdir(this.directory, { recursive: true })
      await writeFile(file + '.tmp', value, { mode: 0o600 })
      await rename(file + '.tmp', file)
    })
    this.pending = write.catch(() => {})
    return write
  }
  get address() { return this.settings.address }
  get port() { return this.settings.port }
  async setListener(address: string, port: number) {
    const previous = { address: this.settings.address, port: this.settings.port }
    Object.assign(this.settings, { address, port })
    try { await this.persist() }
    catch (error) { Object.assign(this.settings, previous); throw error }
  }
  invalidate() {
    this.sessionKey = undefined
    this.lifetime.abort()
    this.lifetime = new AbortController()
    this.clearFiles()
  }
  async revoke() {
    this.invalidate()
    delete this.settings.grant
    await this.persist()
  }
  async issue() {
    const user = this.current()
    if (!user) throw new ApiError('AUTH', '请先登录 Gitea。')
    this.invalidate()
    const secret = randomBytes(32).toString('base64url')
    const grant: Grant = { digest: createHash('sha256').update(secret).digest('hex'), baseUrl: user.baseUrl, userId: user.user.id,
      repositories: user.repositories.map(r => ({ id: r.id, name: r.full_name })) }
    this.settings.grant = grant
    this.sessionKey = secret
    try {
      grant.encryptedKey = await this.protection?.encrypt(secret).catch(() => undefined)
      if (this.settings.grant !== grant) throw new ApiError('CANCELLED', '密钥已变更。')
      await this.persist()
    } catch (error) { if (this.settings.grant === grant) await this.revoke(); throw error }
    if (this.settings.grant !== grant) throw new ApiError('CANCELLED', '密钥已变更。')
    return secret
  }
  authorized() {
    const current = this.current(), grant = this.settings.grant
    if (!current || !grant || grant.baseUrl !== current.baseUrl || grant.userId !== current.user.id || !Array.isArray(grant.repositories)) return
    const repositories = current.repositories.filter(r => grant.repositories.some(g => g.id === r.id && g.name === r.full_name))
    if (repositories.length) return { ...current, repositories }
  }
  async keyForConfig() {
    if (!this.authorized()) throw new ApiError('AUTH', '请先登录并生成个人密钥。')
    const grant = this.settings.grant!
    let secret = this.sessionKey
    if (!secret && grant.encryptedKey) secret = await this.protection?.decrypt(grant.encryptedKey).catch(() => undefined)
    if (!secret) throw new ApiError('KEY_UNAVAILABLE', '无法恢复当前密钥。请重置一次个人密钥，再复制配置；已有客户端需同步更新。')
    if (!this.authenticate('Bearer ' + secret)) throw new ApiError('CANCELLED', '密钥已变更，请重新复制。')
    return secret
  }
  authenticate(header?: string) {
    const grant = this.settings.grant, identity = this.authorized()
    const match = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(header || '')
    if (!match || !identity || !grant || !/^[a-f0-9]{64}$/.test(grant.digest)) return
    if (!timingSafeEqual(Buffer.from(grant.digest, 'hex'), createHash('sha256').update(match[1]).digest())) return
    return { identity, signal: this.lifetime.signal, scope: grant.digest }
  }
}
