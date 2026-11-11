import type { ConfigBackend } from '../main/operations'
import type { ConnectionInput, PublicConfig } from '../shared/types'

// A web development session never reads or writes Electron's persistent credentials.
export class MemoryConfig implements ConfigBackend {
  private value: ConnectionInput = { baseUrl: 'http://10.52.41.10:3000', username: '', password: '', remember: false }
  private repository = 'admin/CFSU_DOC'
  public(): PublicConfig { return { baseUrl: this.value.baseUrl, username: this.value.username, remember: false, hasPassword: !!this.value.password, repository: this.repository, selectedRepositories: this.value.selectedRepositories } }
  connection(input?: ConnectionInput): ConnectionInput {
    if (!input) return { ...this.value, repository: this.repository }
    return { ...input, password: input.password || (input.username === this.value.username && input.baseUrl.replace(/\/+$/, '') === this.value.baseUrl ? this.value.password : '') }
  }
  async save(input: ConnectionInput): Promise<string | undefined> { this.value = { ...input, remember: false }; return input.remember ? 'Web 调试模式仅在开发进程内存中保留密码，停止服务后清除。' : undefined }
  async select(repo: string): Promise<void> { this.repository = repo; if ((this.value.selectedRepositories?.length || 0) <= 1) this.value.selectedRepositories = [repo] }
  async logout(): Promise<void> { this.value.password = '' }
}

