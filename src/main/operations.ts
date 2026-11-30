import { ApiError, GiteaClient, normalizeBaseUrl } from './api'
import { SessionGuard } from './session'
import { matchesPreviewFormat, previewFormat } from '../shared/attachmentPreview'
import { commentSearchFields } from '../shared/issueSearch'
import { changeScope, IssueChangeTracker, type ChangeStorage } from './issueChanges'
import type { Attachment, AttachmentUpload, Comment, ConnectionInput, Context, GroupInput, ImageUpload, Issue, IssueInput, IssueDateRange, IssueSearchSource, IssueState, Label, LabelInput, Milestone, Project, PublicConfig, Repository, Snapshot, User } from '../shared/types'

export interface ConfigBackend {
  public(): PublicConfig
  connection(input?: ConnectionInput): ConnectionInput
  save(input: ConnectionInput): Promise<string | undefined>
  select(repo: string): Promise<void>
  logout(): Promise<void>
}

export function createOperations(config: ConfigBackend, openExternal: (url: string) => Promise<void>, changeStorage?: ChangeStorage, initialGeneration = 0) {
const changeTracker = new IssueChangeTracker(changeStorage)
let account: { baseUrl: string; user: User } | undefined
let client: GiteaClient | undefined
const snapshotClients = new Map<string, GiteaClient>()
function cancelSnapshots(): void {
  for (const pending of snapshotClients.values()) pending.cancel()
  snapshotClients.clear()
}
let resettingChanges = false
const metadataCache = new Map<string, { value: Omit<Snapshot, 'issues'>; expires: number }>()
let repositories: Repository[] = []
let selected: Repository | undefined
let lockedRepository = ''
let allowedRepositories: string[] = []
const guard = new SessionGuard(initialGeneration)
function service(): GiteaClient { if (!client) throw new ApiError('AUTH', '请先配置连接并登录。'); return client }
function scope(context: Context): string {
  guard.check(context)
  const repository = repositories.find(repo => repo.full_name === context.repo)
  if (!account || !repository) throw new ApiError('AUTH', '请先配置连接并登录。')
  return changeScope(account.baseUrl, account.user.id, repository.id)
}
function positive(value: number): void { if (!Number.isSafeInteger(value) || value <= 0) throw new ApiError('VALIDATION', '记录编号无效。') }
function kindCheck(kind: string): asserts kind is 'project' | 'milestone' { if (!['project', 'milestone'].includes(kind)) throw new ApiError('VALIDATION', '分类无效。') }
function writable(context: Context): void { guard.check(context); if (repositories.find(r => r.full_name === context.repo)?.archived) throw new ApiError('ARCHIVED', '仓库已归档，无法修改。', 423) }
async function scoped<T>(context: Context, action: (c: GiteaClient) => Promise<T>): Promise<T> {
  guard.check(context); const result = await action(service()); guard.check(context); return result
}
function connection(input?: ConnectionInput): ConnectionInput {
  const value = config.connection(input)
  value.baseUrl = normalizeBaseUrl(value.baseUrl)
  if (!value.username.trim() || !value.password || value.username.includes(':')) throw new ApiError('VALIDATION', '请填写有效账号和密码。')
  return value
}
async function loadSnapshot(context: Context, state: IssueState, range?: IssueDateRange, issuesOnly = false, view = '') {
  guard.check(context)
  if (resettingChanges) throw new ApiError('BUSY', '正在同步清单并清理变更标识，请稍后重试。')
  snapshotClients.get(view)?.cancel()
  const next = new GiteaClient(connection())
  snapshotClients.set(view, next)
  try {
    const key = scope(context)
    const check = () => {
      guard.check(context)
      if (snapshotClients.get(view) !== next) throw new ApiError('CANCELLED', '状态筛选已切换，此次加载已取消。')
    }
    const started = await changeTracker.read(key, check)
    const cached = issuesOnly ? metadataCache.get(context.repo) : undefined
    const metadata = cached && cached.expires > Date.now() ? cached.value : undefined
    const result = await scoped(context, () => next.snapshot(context.repo, state, range, metadata, account?.user))
    check()
    if (!metadata) {
      const { issues: _, ...value } = result
      metadataCache.set(context.repo, { value, expires: Date.now() + 30000 })
    }
    const localChanges = state === 'open'
      ? await changeTracker.observe(key, result.issues, started.revision, check)
      : await changeTracker.read(key, check)
    check()
    return { ...result, localChanges }
  } finally { if (snapshotClients.get(view) === next) snapshotClients.delete(view) }
}
const methods = {
  issuePreview: (context: Context, number: number) => {
    positive(number)
    return scoped(context, async client => {
      const { data } = await client.request<Issue>(`${client.repoPath(context.repo)}/issues/${number}`)
      return { title: data.title, body: data.body, html_url: data.html_url }
    })
  },
  issueWindowMetadata: (context: Context) => scoped(context, client => client.repositoryMetadata(context.repo, account?.user)),
  config: () => config.public(),
  testConnection: async (input: ConnectionInput) => {
    const candidate = new GiteaClient(connection(input))
    const user = await candidate.user(), repositories = await candidate.repos()
    return { user, repositories }
  },
  connect: async (input?: ConnectionInput) => {
    if (client) {
      if (input) throw new ApiError('REPO_LOCKED', '当前工作区仓库已固定，请先退出登录后再更换连接或仓库。')
      return { user: await client.user(), repositories, config: config.public() }
    }
    const value = connection(input), next = new GiteaClient(value)
    const user = await next.user(), repos = await next.repos()
    const repository = value.repository || (!input ? config.public().repository : '')
    const chosen = value.selectedRepositories ?? (repository ? [repository] : [])
    if (!Array.isArray(chosen) || !chosen.length || chosen.some(name => typeof name !== 'string' || !repos.some(repo => repo.full_name === name))) throw new ApiError('VALIDATION', '请先验证账号并选择可访问的仓库。')
    value.selectedRepositories = [...new Set(chosen)]; value.repository = value.selectedRepositories[0]
    if (client) throw new ApiError('REPO_LOCKED', '另一连接已进入工作区，请先退出登录后再更换仓库。')
    guard.change(value.repository); selected = undefined
    const warning = await config.save(value)
    await config.select(value.repository)
    client = next; account = { baseUrl: value.baseUrl, user }; repositories = repos; lockedRepository = value.repository; allowedRepositories = value.selectedRepositories
    if (allowedRepositories.length > 1) guard.allow(allowedRepositories)
    return { user, repositories, config: config.public(), warning }
  },
  logout: async () => { metadataCache.clear(); guard.change(); changeTracker.clearReceipts(); account = undefined; client?.cancel(); cancelSnapshots(); client = undefined; selected = undefined; repositories = []; lockedRepository = ''; allowedRepositories = []; await config.logout() },
  selectRepository: async (repo: string, state: IssueState = 'open', range?: IssueDateRange, view = '') => {
    if (!allowedRepositories.includes(repo)) throw new ApiError('REPO_LOCKED', '当前工作区仓库已固定，请先退出登录后再选择其他仓库。')
    const target = repositories.find(r => r.full_name === repo)
    if (!target) throw new ApiError('VALIDATION', '请选择当前账号有权访问的仓库。')
    const context = allowedRepositories.length > 1 || guard.repo === repo ? { generation: guard.generation, repo } : guard.change(repo)
    if (!view) service().cancel()
    selected = target
    const snapshot = await loadSnapshot(context, state, range, false, view)
    selected = snapshot.repository; repositories = repositories.map(r => r.full_name === repo ? snapshot.repository : r); await config.select(repo)
    return { context, snapshot }
  },
  refresh: async (context: Context, state: IssueState = 'open', range?: IssueDateRange, issuesOnly = false, view = '') => {
    const snapshot = await loadSnapshot(context, state, range, issuesOnly === true, view); selected = snapshot.repository; repositories = repositories.map(r => r.full_name === context.repo ? snapshot.repository : r); return snapshot
  },
  closedMilestoneIssues: (context: Context, milestone: number) => {
    if (!Number.isSafeInteger(milestone) || milestone < 0) throw new ApiError('VALIDATION', '里程碑编号无效。')
    return scoped(context, async client => {
      const query = milestone ? '&milestones=' + milestone : ''
      const issues = await client.list<Issue>(client.repoPath(context.repo) + '/issues?state=closed&type=issues' + query)
      return issues.filter(issue => !issue.pull_request && issue.state === 'closed' && (issue.milestone?.id || 0) === milestone)
    })
  },
  issueSearchFields: (context: Context, number: number, source: IssueSearchSource) => {
    positive(number)
    return scoped(context, async client => {
      const path = `${client.repoPath(context.repo)}/issues/${number}`
      if (source === 'comments') {
        const comments = await client.list<Comment>(`${path}/comments`)
        return commentSearchFields(comments)
      }
      if (source !== 'attachments') throw new ApiError('VALIDATION', '搜索范围无效。')
      const { data } = await client.request<Attachment[]>(`${path}/assets`)
      return data.map(asset => asset.name)
    })
  },
  detail: async (context: Context, number: number) => {
    positive(number)
    const key = scope(context), version = await changeTracker.capture(key, number, () => guard.check(context))
    const detail = await scoped(context, c => c.detail(context.repo, number))
    return { ...detail, changeToken: changeTracker.receipt(key, { ...detail.issue, comments: detail.comments.length }, version) }
  },
  ackIssueChanges: async (context: Context, number: number, token: string) => {
    positive(number)
    if (typeof token !== 'string' || token.length > 128) throw new ApiError('VALIDATION', '已读凭据无效。')
    return changeTracker.acknowledge(scope(context), number, token, () => guard.check(context))
  },
  issueChanges: async (context: Context) => changeTracker.read(scope(context), () => guard.check(context)),
  resetIssueChanges: (context: Context, targets = allowedRepositories) => guard.write(context, async () => {
    if (!targets.length || targets.some(repo => !allowedRepositories.includes(repo))) throw new ApiError('FORBIDDEN', '仓库超出工作区范围。')
    const next = new GiteaClient(connection())
    resettingChanges = true
    cancelSnapshots()
    snapshotClients.set('', next)
    const check = () => {
      guard.check(context)
      if (snapshotClients.get('') !== next) throw new ApiError('CANCELLED', '此次清理已取消。')
    }
    try {
      // Fetch every repository completely before clearing any existing notifications.
      const workspaces = []
      for (const repo of targets) {
        const target = { generation: context.generation, repo }, key = scope(target)
        const snapshot = await next.snapshot(repo, 'open', undefined, undefined, account?.user)
        check()
        workspaces.push({ context: target, snapshot, key })
      }
      const changes = await changeTracker.reset(workspaces.map(({ key, snapshot }) => ({ key, issues: snapshot.issues })), check)
      check()
      return workspaces.map(({ context, snapshot }, index) => {
        const { issues: _, ...metadata } = snapshot
        metadataCache.set(context.repo, { value: metadata, expires: Date.now() + 30000 })
        return { context, snapshot: { ...snapshot, localChanges: changes[index] } }
      })
    } finally {
      resettingChanges = false
      if (snapshotClients.get('') === next) snapshotClients.delete('')
    }
  }),
  saveIssue: (context: Context, input: IssueInput, original?: Issue) => {
    writable(context); if (original) positive(original.number)
    return guard.write(context, () => changeTracker.saveLocalIssue(scope(context), () => service().saveIssue(context.repo, input, original), original, () => guard.check(context)))
  },
  setIssueState: (context: Context, original: Issue, state: 'open' | 'closed') => {
    writable(context); positive(original.number)
    return guard.write(context, () => service().setIssueState(context.repo, original, state))
  },
  addComment: (context: Context, number: number, body: string) => {
    writable(context); positive(number)
    return guard.write(context, () => changeTracker.changeLocalCommentCount(scope(context), number, 1, () => service().addComment(context.repo, number, body), () => guard.check(context)))
  },
  editComment: (context: Context, number: number, id: number, original: string, body: string) => {
    writable(context); positive(number); positive(id)
    return guard.write(context, () => service().editComment(context.repo, number, id, original, body))
  },
  deleteComment: (context: Context, number: number, id: number, original: string) => {
    writable(context); positive(number); positive(id)
    return guard.write(context, () => changeTracker.changeLocalCommentCount(scope(context), number, -1, () => service().deleteComment(context.repo, number, id, original), () => guard.check(context)))
  },
  uploadIssueImage: (context: Context, number: number, image: ImageUpload) => {
    writable(context); positive(number)
    return guard.write(context, () => service().uploadIssueImage(context.repo, number, image))
  },
  deleteAttachment: (context: Context, number: number, id: number, commentId?: number) => {
    writable(context); positive(number); positive(id)
    if (commentId !== undefined) positive(commentId)
    return guard.write(context, () => service().deleteAttachment(context.repo, number, id, commentId))
  },
  uploadIssueAttachment: (context: Context, number: number, file: AttachmentUpload) => {
    writable(context); positive(number)
    return guard.write(context, () => service().uploadIssueAttachment(context.repo, number, file))
  },
  uploadCommentAttachment: (context: Context, number: number, id: number, original: string, file: AttachmentUpload) => {
    writable(context); positive(number); positive(id)
    return guard.write(context, () => service().uploadCommentAttachment(context.repo, number, id, original, file))
  },
  issueImage: (context: Context, number: number, uuid: string) => {
    positive(number); return scoped(context, client => client.issueImage(context.repo, number, uuid))
  },
  previewIssueAttachment: async (context: Context, number: number, uuid: string) => {
    const attachment = await prepareIssueAttachment(context, number, uuid)
    if (!previewFormat(attachment.name)) throw new ApiError('FORMAT', '该类型的附件仅支持下载。')
    const limit = 64 * 1024 * 1024
    const checkSize = (size: number) => {
      if (size > limit) throw new ApiError('FORMAT', '附件超过 64 MiB，请下载后查看。')
    }
    checkSize(attachment.size)
    const chunks: Uint8Array[] = []
    let size = 0
    await attachment.download(async body => {
      await body.pipeTo(new WritableStream({ write(chunk) {
        size += chunk.byteLength
        checkSize(size)
        chunks.push(chunk)
      } }))
    })
    const bytes = new Uint8Array(size)
    let offset = 0
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
    if (!matchesPreviewFormat(attachment.name, bytes)) throw new ApiError('FORMAT', '文件内容与附件格式不符，无法预览。')
    return { name: attachment.name, bytes: bytes.buffer }
  },
  saveGroup: (context: Context, kind: 'project' | 'milestone', input: GroupInput, original?: Project | Milestone) => {
    writable(context); kindCheck(kind); if (original) positive(original.id)
    metadataCache.delete(context.repo)
    return guard.write(context, () => service().saveGroup(context.repo, kind, input, original))
  },
  saveLabel: (context: Context, input: LabelInput, original?: Label) => {
    writable(context); if (original) positive(original.id)
    metadataCache.delete(context.repo)
    return guard.write(context, () => service().saveLabel(context.repo, input, original))
  },
  setGroupState: (context: Context, kind: 'project' | 'milestone', original: Project | Milestone, closed: boolean) => {
    writable(context); kindCheck(kind); positive(original.id)
    metadataCache.delete(context.repo)
    return guard.write(context, () => service().setGroupState(context.repo, kind, original, closed))
  },
  openExternal: async (value: string) => {
    const url = new URL(value)
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new ApiError('VALIDATION', '仅允许打开 HTTP/HTTPS 链接。')
    await openExternal(url.toString())
  }
}

async function prepareIssueAttachment(context: Context, number: number, uuid: string) {
  positive(number)
  const asset = await scoped(context, c => c.issueAttachment(context.repo, number, uuid))
  return {
    name: asset.name, size: asset.size, mimeType: asset.type || 'application/octet-stream',
    download: (consume: (body: ReadableStream<Uint8Array>, contentType?: string) => Promise<void>) =>
      scoped(context, c => c.downloadAttachment(asset, consume))
  }
}
function identity() {
  if (!account) return
  return { ...account, generation: guard.generation, repositories: repositories.filter(r => allowedRepositories.includes(r.full_name)) }
}
return { methods, identity, prepareIssueAttachment, get pendingRemoteWrite() { return guard.pendingRemoteWrite },
  async accessibleRepositories() {
    const generation = guard.generation
    const current = await service().repos()
    if (generation !== guard.generation) throw new ApiError('CANCELLED', '连接已切换。')
    return current
  },
  listAttachments: (context: Context, number: number) => scoped(context, async client => {
    positive(number)
    return (await client.request<Attachment[]>(`${client.repoPath(context.repo)}/issues/${number}/assets`)).data
  }),
  checkContext: (context: Context) => guard.check(context), dispose: () => { metadataCache.clear(); changeTracker.clearReceipts(); cancelSnapshots(); client?.cancel() } }
}

export type Operations = ReturnType<typeof createOperations>
export type WorkspaceIdentity = NonNullable<ReturnType<Operations['identity']>>


