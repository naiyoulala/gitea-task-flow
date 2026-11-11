import type { Comment, ConnectionInput, GroupInput, Issue, IssueInput, Milestone, Project, Repository, Snapshot, User } from '../shared/types'

export class ApiError extends Error {
  constructor(public code: string, message: string, public status?: number) { super(message) }
}
export function normalizeBaseUrl(value: string): string {
  const url = new URL(value)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new ApiError('VALIDATION', '请输入不含账号、查询参数或片段的 HTTP/HTTPS 服务地址。')
  return url.toString().replace(/\/+$/, '')
}
export function assertTitle(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !value.trim() || value.length > 255) throw new ApiError('VALIDATION', '名称不能为空且不能超过 255 个字符。')
}
export function dateValue(value: string): string | undefined {
  if (!value) return undefined
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) !== value) throw new ApiError('VALIDATION', '日期格式应为 YYYY-MM-DD。')
  return `${value}T00:00:00Z`
}
function issueComparable(i: Issue): string {
  return JSON.stringify([i.title, i.body || '', i.state, i.project_id || 0, i.milestone?.id || 0, (i.assignees || []).map(a => a.login).sort(), i.due_date?.slice(0, 10) || '', i.content_version])
}
export function issuePayload(input: IssueInput, original?: Issue): Record<string, unknown> {
  assertTitle(input.title)
  if (typeof input.body !== 'string' || !Array.isArray(input.assignees) || input.assignees.some(a => typeof a !== 'string') || !Number.isSafeInteger(input.project) || input.project < 0 || !Number.isSafeInteger(input.milestone) || input.milestone < 0) throw new ApiError('VALIDATION', '工作内容参数无效。')
  const payload: Record<string, unknown> = { title: input.title.trim(), body: input.body, project: input.project, milestone: input.milestone, assignees: input.assignees }
  const date = dateValue(input.dueDate)
  if (date) payload.due_date = date
  else if (original) payload.unset_due_date = true
  if (original?.content_version !== undefined) payload.content_version = original.content_version
  return payload
}
export class GiteaClient {
  private controllers = new Set<AbortController>()
  readonly baseUrl: string
  constructor(private connection: ConnectionInput, private fetcher: typeof fetch = fetch, private timeout = 20000) {
    this.baseUrl = normalizeBaseUrl(connection.baseUrl)
  }
  cancel(): void { for (const c of this.controllers) c.abort(); this.controllers.clear() }
  async request<T>(path: string, method = 'GET', body?: unknown): Promise<{ data: T; headers: Headers }> {
    const controller = new AbortController(); this.controllers.add(controller)
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; controller.abort() }, this.timeout)
    try {
      const response = await this.fetcher(`${this.baseUrl}/api/v1${path}`, {
        method, signal: controller.signal, redirect: 'error',
        headers: { Accept: 'application/json', Authorization: `Basic ${Buffer.from(`${this.connection.username}:${this.connection.password}`).toString('base64')}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body)
      })
      if (!response.ok) {
        const messages: Record<number, string> = { 401: '账号或密码不正确，请检查连接配置。', 403: '没有执行此操作的权限，或登录已失效。', 404: '目标不存在或当前账号无权访问。', 409: '内容已被其他人修改，请加载最新内容后重新编辑；当前草稿已保留。', 412: '当前数据状态不允许此操作。', 422: '提交的数据未通过 Gitea 校验，请检查字段。', 423: '仓库已归档或内容已锁定，无法修改。', 429: '请求过于频繁，请稍后重试。' }
        throw new ApiError(response.status === 409 ? 'CONFLICT' : 'HTTP', messages[response.status] || `Gitea 请求失败（${response.status}）。`, response.status)
      }
      return { data: response.status === 204 ? undefined as T : await response.json() as T, headers: response.headers }
    } catch (error) {
      if (error instanceof ApiError) throw error
      if (timedOut) throw new ApiError('TIMEOUT', method === 'GET' ? '连接超时，请检查网络后刷新。' : '提交超时，结果未知。请先刷新核对，避免重复创建或发表评论；草稿已保留。')
      if (controller.signal.aborted) throw new ApiError('CANCELLED', '操作已取消。')
      throw new ApiError('NETWORK', method === 'GET' ? '无法连接 Gitea，请检查服务地址和网络。' : '网络异常，提交结果未知。请先刷新核对后再操作；草稿已保留。')
    } finally { clearTimeout(timer); this.controllers.delete(controller) }
  }
  async list<T extends { id: number }>(path: string): Promise<T[]> {
    const result: T[] = [], seen = new Set<number>()
    for (let page = 1; page <= 10000; page++) {
      const { data, headers } = await this.request<T[]>(`${path}${path.includes('?') ? '&' : '?'}limit=50&page=${page}`)
      if (!Array.isArray(data)) throw new ApiError('FORMAT', 'Gitea 列表响应格式不正确。')
      if (!data.length) return result
      let added = 0
      for (const item of data) if (!seen.has(item.id)) { seen.add(item.id); result.push(item); added++ }
      if (!added) throw new ApiError('PAGINATION', '服务返回了重复分页，已停止加载以防显示不完整的数据。')
      const total = headers.get('x-total-count'), link = headers.get('link')
      if (total !== null && Number(total) <= result.length) return result
      if (link && !/rel="?next"?/.test(link)) return result
    }
    throw new ApiError('PAGINATION', '数据量超出本次加载限制。')
  }
  repoPath(repo: string): string {
    const parts = repo.split('/')
    if (parts.length !== 2 || parts.some(p => !p || p === '.' || p === '..')) throw new ApiError('VALIDATION', '仓库标识无效。')
    return `/repos/${parts.map(encodeURIComponent).join('/')}`
  }
  async user(): Promise<User> { return (await this.request<User>('/user')).data }
  async repos(): Promise<Repository[]> { return (await this.list<Repository>('/user/repos')).filter(r => r.has_issues) }
  async snapshot(repo: string): Promise<Snapshot> {
    const path = this.repoPath(repo)
    const [repository, projects, milestones, issues, assignees] = await Promise.all([
      this.request<Repository>(path), this.list<Project>(`${path}/projects?state=all`), this.list<Milestone>(`${path}/milestones?state=all`), this.list<Issue>(`${path}/issues?state=all&type=issues`), this.request<User[]>(`${path}/assignees`)
    ])
    return { repository: repository.data, projects, milestones, issues: issues.filter(i => !i.pull_request), assignees: assignees.data }
  }
  async detail(repo: string, number: number): Promise<{ issue: Issue; comments: Comment[] }> {
    const path = `${this.repoPath(repo)}/issues/${number}`
    const [issue, comments] = await Promise.all([this.request<Issue>(path), this.request<Comment[]>(`${path}/comments`)])
    return { issue: issue.data, comments: comments.data.sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id - b.id) }
  }
  async checkIssue(repo: string, original: Issue): Promise<void> {
    const { data: latest } = await this.request<Issue>(`${this.repoPath(repo)}/issues/${original.number}`)
    if (issueComparable(latest) !== issueComparable(original)) throw new ApiError('CONFLICT', '此工作内容已发生变化。当前草稿已保留，请加载最新内容后重新编辑。', 409)
  }
  async saveIssue(repo: string, input: IssueInput, original?: Issue): Promise<Issue> {
    const payload = issuePayload(input, original)
    if (original) await this.checkIssue(repo, original)
    return (await this.request<Issue>(`${this.repoPath(repo)}/issues${original ? `/${original.number}` : ''}`, original ? 'PATCH' : 'POST', payload)).data
  }
  async setIssueState(repo: string, original: Issue, state: 'open' | 'closed'): Promise<Issue> {
    if (!['open', 'closed'].includes(state)) throw new ApiError('VALIDATION', '状态无效。')
    await this.checkIssue(repo, original)
    return (await this.request<Issue>(`${this.repoPath(repo)}/issues/${original.number}`, 'PATCH', { state })).data
  }
  async addComment(repo: string, number: number, body: string): Promise<Comment> {
    if (typeof body !== 'string' || !body.trim()) throw new ApiError('VALIDATION', '评论不能为空。')
    return (await this.request<Comment>(`${this.repoPath(repo)}/issues/${number}/comments`, 'POST', { body })).data
  }
  async checkGroup(repo: string, kind: 'project' | 'milestone', original: Project | Milestone): Promise<void> {
    const { data: latest } = await this.request<Project | Milestone>(`${this.repoPath(repo)}/${kind}s/${original.id}`)
    const comparable = (g: Project | Milestone) => JSON.stringify([g.title, g.description || '', 'is_closed' in g ? g.is_closed : g.state, 'due_on' in g ? g.due_on : null])
    if (comparable(latest) !== comparable(original)) throw new ApiError('CONFLICT', '该项目或里程碑已发生变化，请刷新后重新编辑；当前草稿已保留。', 409)
  }
  async saveGroup(repo: string, kind: 'project' | 'milestone', input: GroupInput, original?: Project | Milestone): Promise<Project | Milestone> {
    assertTitle(input.title)
    if (original) await this.checkGroup(repo, kind, original)
    const payload: Record<string, unknown> = { title: input.title.trim(), description: input.description }
    if (kind === 'project' && !original) Object.assign(payload, { template_type: 'none', card_type: 'images_and_text' })
    if (kind === 'milestone') payload.due_on = dateValue(input.dueDate || '') || '0001-01-01T00:00:00Z'
    return (await this.request<Project | Milestone>(`${this.repoPath(repo)}/${kind}s${original ? `/${original.id}` : ''}`, original ? 'PATCH' : 'POST', payload)).data
  }
  async setGroupState(repo: string, kind: 'project' | 'milestone', original: Project | Milestone, closed: boolean): Promise<Project | Milestone> {
    await this.checkGroup(repo, kind, original)
    const path = `${this.repoPath(repo)}/${kind}s/${original.id}`
    return (await this.request<Project | Milestone>(kind === 'project' ? `${path}/${closed ? 'close' : 'open'}` : path, kind === 'project' ? 'POST' : 'PATCH', kind === 'project' ? undefined : { state: closed ? 'closed' : 'open' })).data
  }
}
