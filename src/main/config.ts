import { app, safeStorage } from 'electron'
import { readFile, writeFile, mkdir, rename } from 'node:fs/promises'
import { join } from 'node:path'
import type { ConnectionInput, PublicConfig } from '../shared/types'

interface Stored { baseUrl: string; username: string; secret?: string; repository: string; remember: boolean; selectedRepositories?: string[]; clipboardMonitoring?: boolean }
export class ConfigStore {
  private stored: Stored = { baseUrl: 'http://10.52.41.10:3000', username: '', repository: 'admin/CFSU_DOC', remember: false }
  private password = ''
  private pendingWrite = Promise.resolve()
  get clipboardMonitoring(): boolean { return this.stored.clipboardMonitoring !== false }
  private get file(): string { return join(app.getPath('userData'), 'connection.json') }
  async load(): Promise<void> {
    try {
      const value = JSON.parse(await readFile(this.file, 'utf8')) as Stored
      if (typeof value.baseUrl !== 'string' || typeof value.username !== 'string' || typeof value.repository !== 'string') return
      this.stored = value
      if (value.secret && await safeStorage.isAsyncEncryptionAvailable()) {
        try { this.password = (await safeStorage.decryptStringAsync(Buffer.from(value.secret, 'base64'))).result } catch { this.password = '' }
      }
    } catch { /* First launch or unreadable settings: use defaults. */ }
  }
  public(): PublicConfig { return { baseUrl: this.stored.baseUrl, username: this.stored.username, repository: this.stored.repository, selectedRepositories: this.stored.selectedRepositories, remember: this.stored.remember, hasPassword: !!this.password, clipboardMonitoring: this.clipboardMonitoring } }
  connection(input?: ConnectionInput): ConnectionInput {
    if (!input) return { ...this.public(), password: this.password }
    return { ...input, password: input.password || (input.username === this.stored.username && input.baseUrl.replace(/\/+$/, '') === this.stored.baseUrl ? this.password : '') }
  }
  async save(input: ConnectionInput): Promise<string | undefined> {
    this.password = input.password
    const canEncrypt = await safeStorage.isAsyncEncryptionAvailable()
    this.stored = { baseUrl: input.baseUrl, username: input.username, remember: input.remember && canEncrypt, repository: this.stored.repository, selectedRepositories: input.selectedRepositories,
      secret: input.remember && canEncrypt ? (await safeStorage.encryptStringAsync(input.password)).toString('base64') : undefined, clipboardMonitoring: this.clipboardMonitoring }
    await this.persist()
    return input.remember && !canEncrypt ? '系统加密不可用，密码仅保留于当前会话。' : undefined
  }
  async select(repo: string): Promise<void> { this.stored.repository = repo; if ((this.stored.selectedRepositories?.length || 0) <= 1) this.stored.selectedRepositories = [repo]; await this.persist() }
  async logout(): Promise<void> { this.password = ''; delete this.stored.secret; this.stored.remember = false; await this.persist() }
  setClipboardMonitoring(enabled: boolean): Promise<void> { return this.persist({ clipboardMonitoring: enabled }) }
  private persist(changes: Partial<Stored> = {}): Promise<void> {
    const write = this.pendingWrite.then(async () => {
      await mkdir(app.getPath('userData'), { recursive: true })
      await writeFile(`${this.file}.tmp`, JSON.stringify({ ...this.stored, ...changes }, null, 2), 'utf8')
      await rename(`${this.file}.tmp`, this.file)
      Object.assign(this.stored, changes)
    })
    this.pendingWrite = write.catch(() => {})
    return write
  }
}

