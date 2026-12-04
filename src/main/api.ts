import type { Attachment, AttachmentUpload, Comment, ConnectionInput, GroupInput, ImageUpload, Issue, IssueInput, IssueDateRange, IssueState, Label, LabelInput, Milestone, Project, Repository, Snapshot, User } from '../shared/types'
import { recentIssueRange } from '../shared/issueRange'
import { issueProjectIds } from '../shared/issueProjects'
import { AsyncLocalStorage } from 'node:async_hooks'
import { calendarDate } from '../shared/dates'
import { IMAGE_MIME_TYPES, imageMime } from '../shared/images'
import type { IssueDetail, TimelineEvent } from '../shared/types'

export const requestLifetime = new AsyncLocalStorage<AbortSignal>()
export class ApiError extends Error {
  constructor(public code: string, message: string, public status?: number, public outcome?: 'unknown') { super(message) }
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
  if (calendarDate(value) !== value) throw new ApiError('VALIDATION', '日期格式应为 YYYY-MM-DD。')
  return `${value}T00:00:00Z`
}
export function issueComparable(i: Issue): string {
  return JSON.stringify([i.title, i.body || '', i.state, issueProjectIds(i).sort((a, b) => a - b), i.milestone?.id || 0, (i.assignees || []).map(a => a.login).sort(), calendarDate(i.due_date), labelIds(i.labels)])
}
function labelIds(labels: Label[] | null | undefined): number[] { return (labels || []).map(label => label.id).sort((a, b) => a - b) }
export function issuePayload(input: IssueInput, original?: Issue): Record<string, unknown> {
  assertTitle(input.title)
  if (typeof input.body !== 'string' || !Array.isArray(input.assignees) || input.assignees.some(a => typeof a !== 'string') || !Number.isSafeInteger(input.milestone) || input.milestone < 0) throw new ApiError('VALIDATION', '工作内容参数无效。')
  const ids = Array.isArray(input.project) ? [...new Set(input.project)] : input.project === 0 ? [] : [input.project]
  if (ids.some(id => !Number.isSafeInteger(id) || id <= 0)) throw new ApiError('VALIDATION', '项目参数无效。')
  const payload: Record<string, unknown> = { title: input.title.trim(), body: input.body, milestone: input.milestone, assignees: input.assignees }
  const previous = original && issueProjectIds(original)
  if (!previous || ids.length !== previous.length || ids.some(id => !previous.includes(id))) {
    // A new issue has no response shape yet. Each Gitea version reads its own field.
    if (!original || original.projects !== undefined) payload.projects = ids
    if (original?.projects === undefined) payload.project = ids[0] || 0
  }
  if (!Array.isArray(input.labels) || input.labels.some(id => !Number.isSafeInteger(id) || id <= 0)) throw new ApiError('VALIDATION', '标签参数无效，请重新选择标签。')
  if (!original) payload.labels = [...new Set(input.labels)]
  if (input.dueDate !== undefined && input.dueDate !== calendarDate(original?.due_date)) {
    if (typeof input.dueDate !== 'string') throw new ApiError('VALIDATION', '日期参数无效。')
    const date = dateValue(input.dueDate)
    if (date) payload.due_date = date
    else if (original) payload.unset_due_date = true
  }
  if (original?.content_version !== undefined) payload.content_version = original.content_version
  return payload
}
interface RepoTeam { id: number; permission: string; units?: string[]; units_map?: Record<string, string> }
function grantsWrite(mode?: string): boolean { return mode === 'write' || mode === 'admin' || mode === 'owner' }

export class GiteaClient {
  private controllers = new Set<AbortController>()
  private requestGeneration = 0
  readonly baseUrl: string
  constructor(private connection: ConnectionInput, private fetcher: typeof fetch = fetch, private timeout = 20000) {
    this.baseUrl = normalizeBaseUrl(connection.baseUrl)
  }
  cancel(): void { this.requestGeneration++; for (const c of this.controllers) c.abort(); this.controllers.clear() }
  async request<T>(path: string, method = 'GET', body?: unknown): Promise<{ data: T; headers: Headers }> {
    return this.withResponse(`/api/v1${path}`, method, body, 'application/json', async response => ({
      data: response.status === 204 ? undefined as T : await response.json() as T, headers: response.headers
    }))
  }
  private async withResponse<T>(path: string, method: string, body: unknown, accept: string, read: (response: Response) => Promise<T>): Promise<T> {
    const controller = new AbortController(); this.controllers.add(controller)
    const lifetime = requestLifetime.getStore()
    const signal = lifetime ? AbortSignal.any([lifetime, controller.signal]) : controller.signal
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; controller.abort() }, this.timeout)
    try {
      const multipart = body instanceof FormData
      const response = await this.fetcher(`${this.baseUrl}${path}`, {
        method, signal, redirect: 'error',
        headers: { Accept: accept, Authorization: `Basic ${Buffer.from(`${this.connection.username}:${this.connection.password}`).toString('base64')}`, ...(body === undefined || multipart ? {} : { 'Content-Type': 'application/json' }) },
        body: multipart ? body : body === undefined ? undefined : JSON.stringify(body)
      })
      if (!response.ok) {
        if (response.status === 413) throw new ApiError('HTTP', '提交内容超过服务器允许的大小。', 413)
        const messages: Record<number, string> = { 401: '账号或密码不正确，请检查连接配置。', 403: '没有执行此操作的权限，或登录已失效。', 404: '目标不存在或当前账号无权访问。', 409: '内容已被其他人修改，请加载最新内容后重新编辑；当前草稿已保留。', 412: '当前数据状态不允许此操作。', 422: '提交的数据未通过 Gitea 校验，请检查字段。', 423: '仓库已归档或内容已锁定，无法修改。', 429: '请求过于频繁，请稍后重试。' }
        throw new ApiError(response.status === 409 ? 'CONFLICT' : 'HTTP', messages[response.status] || `Gitea 请求失败（${response.status}）。`, response.status, method !== 'GET' && response.status >= 500 ? 'unknown' : undefined)
      }
      // File transfers may take longer than the API timeout once headers arrive.
      if (accept === 'application/octet-stream') clearTimeout(timer)
      return await read(response)
    } catch (error) {
      if (error instanceof ApiError) throw error
      const outcome = method === 'GET' ? undefined : 'unknown'
      if (timedOut) throw new ApiError('TIMEOUT', method === 'GET' ? '连接超时，请检查网络后刷新。' : '提交超时，结果未知。请先刷新核对，避免重复创建或发表评论；草稿已保留。', undefined, outcome)
      if (signal.aborted) throw new ApiError('CANCELLED', '操作已取消。', undefined, outcome)
      throw new ApiError('NETWORK', method === 'GET' ? '无法连接 Gitea，请检查服务地址和网络。' : '网络异常，提交结果未知。请先刷新核对后再操作；草稿已保留。', undefined, outcome)
    } finally { clearTimeout(timer); this.controllers.delete(controller) }
  }
  async list<T extends { id: number }>(path: string): Promise<T[]> {
    const result: T[] = [], seen = new Set<number>()
    const generation = this.requestGeneration
    const checkCancelled = () => { if (generation !== this.requestGeneration) throw new ApiError('CANCELLED', '操作已取消。') }
    const readPage = async (page: number) => {
      checkCancelled()
      const response = await this.request<T[]>(`${path}${path.includes('?') ? '&' : '?'}limit=100&page=${page}`)
      checkCancelled()
      if (!Array.isArray(response.data)) throw new ApiError('FORMAT', 'Gitea 列表响应格式不正确。')
      return response
    }
    const append = (data: T[]) => {
      if (!Array.isArray(data)) throw new ApiError('FORMAT', 'Gitea 列表响应格式不正确。')
      let added = 0
      for (const item of data) if (!seen.has(item.id)) { seen.add(item.id); result.push(item); added++ }
      if (!added) throw new ApiError('PAGINATION', '服务返回了重复分页，已停止加载以防显示不完整的数据。')
    }
    const totalCount = (headers: Headers): number | undefined => {
      const value = headers.get('x-total-count')
      return value !== null && /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : undefined
    }
    const first = await readPage(1)
    if (!first.data.length) return result
    append(first.data)
    const total = totalCount(first.headers)
    if (total !== undefined) {
      if (result.length >= total) return result
      // The service can cap page size below the requested 100; use the actual first page.
      const pages = Math.ceil(total / first.data.length)
      if (pages > 10000) throw new ApiError('PAGINATION', '数据量超出本次加载限制。')
      for (let page = 2; page <= pages; page += 4) {
        const batch = await Promise.all(Array.from({ length: Math.min(4, pages - page + 1) }, (_, index) => readPage(page + index)))
        for (const response of batch) {
          const count = totalCount(response.headers)
          if (!response.data.length || count !== undefined && count !== total) throw new ApiError('PAGINATION', '分页期间数据数量发生变化，请重新刷新；上次完整结果已保留。')
          append(response.data)
        }
      }
      if (result.length !== total) throw new ApiError('PAGINATION', '分页结果不完整，请重新刷新；上次完整结果已保留。')
      return result
    }
    // Without a trustworthy total count, retain sequential pagination and Link handling.
    if (first.headers.get('link') && !/rel="?next"?/.test(first.headers.get('link')!)) return result
    for (let page = 2; page <= 10000; page++) {
      const { data, headers } = await readPage(page)
      if (!data.length) return result
      append(data)
      const count = totalCount(headers), link = headers.get('link')
      if (count !== undefined && count <= result.length) return result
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
  async snapshot(repo: string, state: IssueState = 'open', range?: IssueDateRange, metadata?: Omit<Snapshot, 'issues'>, viewer?: User): Promise<Snapshot> {
    if (!['open', 'closed', 'all'].includes(state)) throw new ApiError('VALIDATION', '工作状态无效。')
    let timeQuery = ''
    if (state !== 'open') {
      const selected = range === undefined ? recentIssueRange() : range
      const valid = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value) && Number.isFinite(Date.parse(value))
      if (!selected || !valid(selected.since) || !valid(selected.before) || Date.parse(selected.since) > Date.parse(selected.before)) throw new ApiError('VALIDATION', '请选择有效的更新时间范围。')
      timeQuery = `&since=${encodeURIComponent(selected.since)}&before=${encodeURIComponent(selected.before)}`
    }
    const path = this.repoPath(repo)
    const [fields, issues] = await Promise.all([
      metadata ?? this.repositoryMetadata(repo, viewer), this.list<Issue>(`${path}/issues?state=${state}&type=issues${timeQuery}`)
    ])
    return { ...fields, issues: issues.filter(issue => !issue.pull_request) }
  }
  async repositoryMetadata(repo: string, viewer?: User): Promise<Omit<Snapshot, 'issues'>> {
    const path = this.repoPath(repo)
    const [repository, projects, milestones, assignees, labels] = await Promise.all([
      this.request<Repository>(path), this.list<Project>(`${path}/projects?state=all`), this.list<Milestone>(`${path}/milestones?state=all`),
      this.request<User[]>(`${path}/assignees`), this.list<Label>(`${path}/labels`)
    ])
    const commentAccess = viewer && viewer.id > 0 ? { viewerId: viewer.id, canWriteIssues: await this.canWriteIssues(repository.data, viewer) } : undefined
    return { repository: repository.data, projects, milestones, assignees: assignees.data, labels, commentAccess }
  }
  private async canWriteIssues(repo: Repository, viewer: User): Promise<boolean> {
    if (repo.archived || !repo.has_issues) return false
    if (repo.owner.id === viewer.id || repo.permissions?.admin === true) return true
    const path = this.repoPath(repo.full_name)
    const collaborator = `${path}/collaborators/${encodeURIComponent(viewer.login)}`
    // A direct collaborator's repository access level applies to all enabled units.
    try {
      if ((await this.request(collaborator)).data === undefined) {
        const { data } = await this.request<{ permission: string }>(`${collaborator}/permission`)
        if (grantsWrite(data.permission)) return true
      }
    } catch (error) {
      if (!(error instanceof ApiError) || error.code === 'CANCELLED') throw error
    }
    try {
      const { data: teams } = await this.request<RepoTeam[]>(`${path}/teams`)
      if (!Array.isArray(teams)) return false
      // Older Gitea versions apply a single team mode to each listed unit.
      const writers = teams.filter(team => team.units_map
        ? grantsWrite(team.units_map['repo.issues'])
        : team.units?.includes('repo.issues') && grantsWrite(team.permission))
      if (!writers.length) return false
      const memberships = new Set((await this.list<RepoTeam>('/user/teams')).map(team => team.id))
      return writers.some(team => memberships.has(team.id))
    } catch (error) {
      if (!(error instanceof ApiError) || error.code === 'CANCELLED') throw error
      return false
    }
  }
  async detail(repo: string, number: number): Promise<IssueDetail> {
    const path = `${this.repoPath(repo)}/issues/${number}`
    const timeline = this.list<TimelineEvent>(`${path}/timeline`).then(changes => ({ changes, timelineWarning: undefined as string | undefined })).catch(error => {
      if (!(error instanceof ApiError) || error.code === 'CANCELLED') throw error
      return { changes: [] as TimelineEvent[], timelineWarning: error.status === 404 ? '当前 Gitea 未提供变更记录，仍可查看和发表讨论。' : '变更记录加载失败，请刷新重试；讨论仍可正常查看。' }
    })
    const [issue, comments, history] = await Promise.all([this.request<Issue>(path), this.list<Comment>(`${path}/comments`), timeline])
    if (!issue.data.assets?.length) {
      try {
        const { data } = await this.request<Attachment[]>(path + '/assets')
        if (Array.isArray(data)) issue.data.assets = data
      } catch (error) {
        if (!(error instanceof ApiError) || error.code === 'CANCELLED') throw error
        if (error.status !== 404) history.timelineWarning = [history.timelineWarning, '正文附件加载失败，请刷新重试。'].filter(Boolean).join(' ')
      }
    }
    const order = (a: { created_at: string; id: number }, b: { created_at: string; id: number }) => Date.parse(a.created_at) - Date.parse(b.created_at) || a.id - b.id
    return { issue: issue.data, comments: comments.sort(order), changes: history.changes.filter(event => event.type !== 'comment').sort(order), timelineWarning: history.timelineWarning }
  }
  async checkIssue(repo: string, original: Issue): Promise<Issue> {
    const { data: latest } = await this.request<Issue>(`${this.repoPath(repo)}/issues/${original.number}`)
    if (issueComparable(latest) !== issueComparable(original)) throw new ApiError('CONFLICT', '此工作内容已发生变化。当前草稿已保留，请加载最新内容后重新编辑。', 409)
    return latest
  }
  async saveIssue(repo: string, input: IssueInput, original?: Issue): Promise<Issue> {
    // Attachment uploads also advance content_version without changing editable fields.
    // Rebase only after comparing every editable field; PATCH still checks the read version.
    const payload = issuePayload(input, original)
    if (original) {
      const latest = await this.checkIssue(repo, original)
      if (latest.content_version !== undefined) payload.content_version = latest.content_version
    }
    const path = `${this.repoPath(repo)}/issues${original ? `/${original.number}` : ''}`
    const saved = (await this.request<Issue>(path, original ? 'PATCH' : 'POST', payload)).data
    const ids = [...new Set(input.labels)].sort((a, b) => a - b)
    if (original && JSON.stringify(ids) !== JSON.stringify(labelIds(original.labels))) {
      // Gitea's edit endpoint does not accept labels; replacement is a separate write.
      try {
        if (JSON.stringify(labelIds(saved.labels)) !== JSON.stringify(labelIds(original.labels))) throw new ApiError('CONFLICT', '标签已被其他人修改。')
        saved.labels = (await this.request<Label[]>(`${path}/labels`, 'PUT', { labels: ids })).data
      } catch (error) {
        throw new ApiError('PARTIAL_SAVE', `工作内容的其他字段已保存，标签未确认保存成功。${(error as Error).message} 请加载最新内容核对后重新编辑；当前草稿已保留。`)
      }
    }
    return saved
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
  private async checkedComment(repo: string, number: number, id: number, original: string) {
    const issues = `${this.repoPath(repo)}/issues`
    const comments = await this.list<Comment>(`${issues}/${number}/comments`)
    const latest = comments.find(comment => comment.id === id)
    if (!latest) throw new ApiError('NOT_FOUND', '当前工作内容中找不到这条评论，请刷新后核对。', 404)
    if (latest.body !== original) throw new ApiError('CONFLICT', '评论已发生变化，请刷新后核对最新内容。', 409)
    return { path: `${issues}/comments/${id}`, assets: latest.assets }
  }
  async editComment(repo: string, number: number, id: number, original: string, body: string): Promise<Comment> {
    if (typeof body !== 'string' || !body.trim()) throw new ApiError('VALIDATION', '评论不能为空。')
    const { path, assets } = await this.checkedComment(repo, number, id, original)
    const { data } = await this.request<Comment>(path, 'PATCH', { body })
    // Gitea's body-only PATCH can return the comment without loading its attachments.
    return assets?.length && !data.assets?.length ? { ...data, assets } : data
  }
  async deleteComment(repo: string, number: number, id: number, original: string): Promise<void> {
    const { path } = await this.checkedComment(repo, number, id, original)
    await this.request<void>(path, 'DELETE')
  }
  async deleteAttachment(repo: string, number: number, id: number, commentId?: number): Promise<void> {
    const issues = this.repoPath(repo) + '/issues'
    let owner = `${issues}/${number}`
    if (commentId !== undefined) {
      const comments = await this.list<Comment>(`${owner}/comments`)
      if (!comments.some(comment => comment.id === commentId)) throw new ApiError('NOT_FOUND', '当前工作内容中找不到这条评论。', 404)
      owner = `${issues}/comments/${commentId}`
    }
    const path = owner + '/assets'
    const { data } = await this.request<Attachment[]>(path)
    if (!Array.isArray(data)) throw new ApiError('FORMAT', '无法确认附件清单。')
    if (data.some(asset => asset.id === id)) await this.request<void>(`${path}/${id}`, 'DELETE')
  }
  async uploadIssueImage(repo: string, number: number, input: ImageUpload): Promise<Attachment> {
    if (!input || typeof input.name !== 'string' || !IMAGE_MIME_TYPES.includes(input.mimeType)) throw new ApiError('VALIDATION', '请选择 PNG、JPEG、GIF 或 WebP 图片。')
    const extension = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' }[input.mimeType]!
    const name = (input.name.replace(/[^\p{L}\p{N}._-]/gu, '_').slice(0, 100).replace(/\.[^.]*$/, '') || 'clipboard') + '.' + extension
    return this.uploadIssueAttachment(repo, number, { ...input, name })
  }
  async uploadIssueAttachment(repo: string, number: number, input: AttachmentUpload): Promise<Attachment> {
    return this.uploadAttachment(`${this.repoPath(repo)}/issues/${number}/assets`, input)
  }
  async uploadCommentAttachment(repo: string, number: number, id: number, original: string, input: AttachmentUpload): Promise<Attachment> {
    const { path } = await this.checkedComment(repo, number, id, original)
    return this.uploadAttachment(path + '/assets', input)
  }
  private async uploadAttachment(path: string, input: AttachmentUpload): Promise<Attachment> {
    if (!input || typeof input.name !== 'string' || !input.name.trim() || typeof input.mimeType !== 'string' || typeof input.base64 !== 'string') throw new ApiError('VALIDATION', '请选择有效的附件。')
    const bytes = Buffer.from(input.base64, 'base64')
    if (bytes.toString('base64') !== input.base64) throw new ApiError('VALIDATION', '附件内容无效。')
    const mimeType = /^[a-z\d.+-]+\/[a-z\d.+-]+$/i.test(input.mimeType) ? input.mimeType.toLowerCase() : 'application/octet-stream'
    if (IMAGE_MIME_TYPES.includes(mimeType) && imageMime(bytes) !== mimeType) throw new ApiError('VALIDATION', '图片内容或格式无效。')
    const name = input.name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '').slice(-180) || 'attachment'
    const form = new FormData()
    form.append('attachment', new Blob([new Uint8Array(bytes)], { type: mimeType }), name)
    const attachment = (await this.request<Attachment>(path, 'POST', form)).data
    if (!attachment || !/^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i.test(attachment.uuid)) throw new ApiError('FORMAT', '附件可能已上传，但服务未返回有效的附件标识，请先在 Gitea 核对。')
    const url = new URL(attachment.browser_download_url, `${this.baseUrl}/`)
    const expected = new URL(`${this.baseUrl}/attachments/${attachment.uuid}`)
    if (url.href !== expected.href) throw new ApiError('FORMAT', '附件已上传，但服务返回的附件链接不符合当前服务地址，请在 Gitea 核对。')
    return { ...attachment, browser_download_url: url.href }
  }
  async issueAttachment(repo: string, number: number, uuid: string): Promise<Attachment> {
    if (typeof uuid !== 'string' || !/^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i.test(uuid)) throw new ApiError('VALIDATION', '附件标识无效。')
    const attachments = (await this.request<Attachment[]>(`${this.repoPath(repo)}/issues/${number}/assets`)).data
    const direct = attachments.find(asset => asset.uuid === uuid)
    if (direct) return direct
    const comments = await this.list<Comment>(`${this.repoPath(repo)}/issues/${number}/comments`)
    for (const comment of comments) {
      const asset = comment.assets?.find(asset => asset.uuid === uuid)
      if (asset) return asset
    }
    throw new ApiError('FORBIDDEN', '附件不属于当前工作内容或其评论。')
  }
  async issueImage(repo: string, number: number, uuid: string): Promise<string> {
    await this.issueAttachment(repo, number, uuid)
    return this.withResponse(`/attachments/${uuid}`, 'GET', undefined, 'image/*', async response => {
      const bytes = Buffer.from(await response.arrayBuffer())
      const mime = imageMime(bytes)
      if (!mime) throw new ApiError('FORMAT', '附件不是支持的图片格式。')
      return `data:${mime};base64,${bytes.toString('base64')}`
    })
  }
  async downloadAttachment(asset: Attachment, consume: (body: ReadableStream<Uint8Array>, contentType?: string) => Promise<void>): Promise<void> {
    await this.withResponse(`/attachments/${asset.uuid}`, 'GET', undefined, 'application/octet-stream', async response => {
      if (!response.body) throw new ApiError('FORMAT', '附件下载响应缺少文件内容。')
      await consume(response.body, response.headers.get('content-type')?.split(';')[0])
    })
  }
  async checkGroup(repo: string, kind: 'project' | 'milestone', original: Project | Milestone): Promise<void> {
    const { data: latest } = await this.request<Project | Milestone>(`${this.repoPath(repo)}/${kind}s/${original.id}`)
    const comparable = (g: Project | Milestone) => JSON.stringify([g.title, g.description || '', 'is_closed' in g ? g.is_closed : g.state, 'due_on' in g ? g.due_on : null])
    if (comparable(latest) !== comparable(original)) throw new ApiError('CONFLICT', '该项目或里程碑已发生变化，请刷新后重新编辑；当前草稿已保留。', 409)
  }
  async saveLabel(repo: string, input: LabelInput, original?: Label): Promise<Label> {
    assertTitle(input.name)
    if (typeof input.description !== 'string' || typeof input.isArchived !== 'boolean' || typeof input.color !== 'string' || !/^#?[a-f\d]{6}$/i.test(input.color)) throw new ApiError('VALIDATION', '请填写有效的标签名称、描述和六位十六进制颜色（如 #409eff）。')
    const path = `${this.repoPath(repo)}/labels${original ? `/${original.id}` : ''}`
    if (original) {
      const latest = (await this.request<Label>(path)).data
      const comparable = (label: Label) => JSON.stringify([label.name, label.color.replace(/^#/, '').toLowerCase(), label.description || '', !!label.is_archived])
      if (comparable(latest) !== comparable(original)) throw new ApiError('CONFLICT', '标签已被其他人修改，请加载最新版本后重新编辑；当前草稿已保留。', 409)
    }
    return (await this.request<Label>(path, original ? 'PATCH' : 'POST', { name: input.name.trim(), color: `#${input.color.replace(/^#/, '').toLowerCase()}`, description: input.description, is_archived: input.isArchived })).data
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
