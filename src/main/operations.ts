import { ApiError, GiteaClient, normalizeBaseUrl } from './api'
import { SessionGuard } from './session'
import type { ConnectionInput, Context, GroupInput, Issue, IssueInput, Milestone, Project, PublicConfig, Repository } from '../shared/types'

export interface ConfigBackend {
  public(): PublicConfig
  connection(input?: ConnectionInput): ConnectionInput
  save(input: ConnectionInput): Promise<string | undefined>
  select(repo: string): Promise<void>
  logout(): Promise<void>
}

export function createOperations(config: ConfigBackend, openExternal: (url: string) => Promise<void>) {
let client: GiteaClient | undefined
let repositories: Repository[] = []
let selected: Repository | undefined
const guard = new SessionGuard()
function service(): GiteaClient { if (!client) throw new ApiError('AUTH', '请先配置连接并登录。'); return client }
function positive(value: number): void { if (!Number.isSafeInteger(value) || value <= 0) throw new ApiError('VALIDATION', '记录编号无效。') }
function kindCheck(kind: string): asserts kind is 'project' | 'milestone' { if (!['project', 'milestone'].includes(kind)) throw new ApiError('VALIDATION', '分类无效。') }
function writable(context: Context): void { guard.check(context); if (selected?.archived) throw new ApiError('ARCHIVED', '仓库已归档，无法修改。', 423) }
async function scoped<T>(context: Context, action: (c: GiteaClient) => Promise<T>): Promise<T> {
  guard.check(context); const result = await action(service()); guard.check(context); return result
}
function connection(input?: ConnectionInput): ConnectionInput {
  const value = config.connection(input)
  value.baseUrl = normalizeBaseUrl(value.baseUrl)
  if (!value.username.trim() || !value.password || value.username.includes(':')) throw new ApiError('VALIDATION', '请填写有效账号和密码。')
  return value
}
const methods = {
  config: () => config.public(),
  testConnection: async (input: ConnectionInput) => new GiteaClient(connection(input)).user(),
  connect: async (input?: ConnectionInput) => {
    const value = connection(input), next = new GiteaClient(value)
    const user = await next.user(), repos = await next.repos()
    guard.change(); client?.cancel(); selected = undefined
    const warning = await config.save(value)
    client = next; repositories = repos
    return { user, repositories, config: config.public(), warning }
  },
  logout: async () => { guard.change(); client?.cancel(); client = undefined; selected = undefined; repositories = []; await config.logout() },
  selectRepository: async (repo: string) => {
    const target = repositories.find(r => r.full_name === repo)
    if (!target) throw new ApiError('VALIDATION', '请选择当前账号有权访问的仓库。')
    const context = guard.change(repo); service().cancel(); selected = target
    const snapshot = await scoped(context, c => c.snapshot(repo))
    selected = snapshot.repository; await config.select(repo)
    return { context, snapshot }
  },
  refresh: async (context: Context) => {
    const snapshot = await scoped(context, c => c.snapshot(context.repo)); selected = snapshot.repository; return snapshot
  },
  detail: async (context: Context, number: number) => { positive(number); return scoped(context, c => c.detail(context.repo, number)) },
  saveIssue: (context: Context, input: IssueInput, original?: Issue) => {
    writable(context); if (original) positive(original.number)
    return guard.write(context, () => service().saveIssue(context.repo, input, original))
  },
  setIssueState: (context: Context, original: Issue, state: 'open' | 'closed') => {
    writable(context); positive(original.number)
    return guard.write(context, () => service().setIssueState(context.repo, original, state))
  },
  addComment: (context: Context, number: number, body: string) => {
    writable(context); positive(number)
    return guard.write(context, () => service().addComment(context.repo, number, body))
  },
  saveGroup: (context: Context, kind: 'project' | 'milestone', input: GroupInput, original?: Project | Milestone) => {
    writable(context); kindCheck(kind); if (original) positive(original.id)
    return guard.write(context, () => service().saveGroup(context.repo, kind, input, original))
  },
  setGroupState: (context: Context, kind: 'project' | 'milestone', original: Project | Milestone, closed: boolean) => {
    writable(context); kindCheck(kind); positive(original.id)
    return guard.write(context, () => service().setGroupState(context.repo, kind, original, closed))
  },
  openExternal: async (value: string) => {
    const url = new URL(value)
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new ApiError('VALIDATION', '仅允许打开 HTTP/HTTPS 链接。')
    await openExternal(url.toString())
  }
}

return { methods, dispose: () => client?.cancel() }
}
