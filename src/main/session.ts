import { ApiError, requestLifetime } from './api'
import type { Context } from '../shared/types'

export class SessionGuard {
  constructor(public generation = 0) {}
  repo = ''
  private busy = false
  private remoteWrite?: Promise<void>
  get pendingRemoteWrite() { return this.remoteWrite }
  private allowed = new Set<string>()
  allow(repos: string[]): void { this.allowed = new Set(repos) }
  change(repo = ''): Context {
    if (this.busy) throw new ApiError('BUSY', '正在提交更改，请完成后再切换账号或仓库。')
    this.allowed.clear(); this.repo = repo; this.generation++
    return this.context()
  }
  context(): Context { return { generation: this.generation, repo: this.repo } }
  check(context: Context): void {
    if (requestLifetime.getStore()?.aborted) throw new ApiError('CANCELLED', '此次调用授权已结束。')
    if (!context || context.generation !== this.generation || (!this.allowed.has(context.repo) && (context.repo !== this.repo || !this.repo))) throw new ApiError('CANCELLED', '账号或仓库已切换，此操作已取消。')
  }
  async write<T>(context: Context, work: () => Promise<T>): Promise<T> {
    this.check(context)
    if (this.busy) throw new ApiError('BUSY', '正在提交，请勿重复操作。')
    this.busy = true
    let finish: (() => void) | undefined
    if (requestLifetime.getStore()) this.remoteWrite = new Promise(resolve => { finish = resolve })
    try { return await work() }
    finally { this.busy = false; this.remoteWrite = undefined; finish?.() }
  }
}
