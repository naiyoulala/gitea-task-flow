import type { ConfigBackend } from '../main/operations'
import type { ConnectionInput, PublicConfig } from '../shared/types'

// One instance per authenticated browser session. Durable settings live in the browser.
export class MemoryConfig implements ConfigBackend {
  private value: ConnectionInput
  private repository = ''
  constructor(baseUrl = 'http://10.52.41.10:3000') {
    this.value = { baseUrl, username: '', password: '', remember: false }
  }
  public(): PublicConfig { return { baseUrl: this.value.baseUrl, username: this.value.username, remember: this.value.remember, hasPassword: !!this.value.password, repository: this.repository, selectedRepositories: this.value.selectedRepositories } }
  connection(input?: ConnectionInput): ConnectionInput {
    if (!input) return { ...this.value, repository: this.repository }
    return { ...input, password: input.password || (input.username === this.value.username && input.baseUrl.replace(/\/+$/, '') === this.value.baseUrl ? this.value.password : '') }
  }
  async save(input: ConnectionInput): Promise<undefined> { this.value = { ...input }; return undefined }
  async select(repo: string): Promise<void> { this.repository = repo; if ((this.value.selectedRepositories?.length || 0) <= 1) this.value.selectedRepositories = [repo] }
  async logout(): Promise<void> { this.value.password = ''; this.value.remember = false }
}

