import { defineStore } from 'pinia'
import { computed, nextTick, reactive, ref, shallowReactive, watch } from 'vue'
import { defaultFilters, readWorkspaceFilters } from './workspaceFilters'
import { readIssueOrders, type IssueOrders, type IssueRanks } from './issueOrder'
import { commentSearchFields } from '../../shared/issueSearch'
import { inClosedMilestone } from '../../shared/issueProjects'
import { inIssueRange, recentIssueRange } from '../../shared/issueRange'
import type { AttachmentUpload, ClosedMilestones, Comment, Context, Issue, IssueChanges, IssueDateRange, IssueState, Label, PublicConfig, Repository, Result, Snapshot, TimelineEvent, TreeNode, User, Workspace } from '../../shared/types'

export class UiError extends Error { constructor(public code: string, message: string) { super(message) } }
export function unwrap<T>(result: Result<T>): T { if (!result.ok) throw new UiError(result.error.code, result.error.message); return result.data }
export function plain<T>(value: T): T { return JSON.parse(JSON.stringify(value)) as T }
export const useWorkspace = defineStore('workspace', () => {
  const user = ref<User>(), repositories = ref<Repository[]>([]), config = ref<PublicConfig>()
  const context = ref<Context>(), snapshot = ref<Snapshot>(), issue = ref<Issue>(), comments = ref<Comment[]>([])
  const localCommentFields = shallowReactive(new WeakMap<Issue, string[]>())
  const changes = ref<TimelineEvent[]>([]), timelineWarning = ref<string>()
  const busy = ref(false), detailLoading = ref(false), stale = ref(false), syncedAt = ref('')
  const issueState = ref<IssueState>('open')
  const issueRange = ref<IssueDateRange>(recentIssueRange())
  const loadedScope = ref({ state: issueState.value, range: plain(issueRange.value) })
  const filters = reactive(defaultFilters())
  let filterKey: string | undefined
  const filterWarning = ref('')
  function saveFilters(): void {
    if (!filterKey) return
    try {
      const { state, range } = loadedScope.value
      const recent = recentIssueRange()
      const useDefaultRange = state === 'open' && range.since === recent.since && range.before === recent.before
      localStorage.setItem(filterKey, JSON.stringify({ ...filters, state, range: useDefaultRange ? undefined : range }))
      filterWarning.value = ''
    } catch { filterWarning.value = '无法保存筛选条件，本次选择仍然有效。' }
  }
  watch([filters, loadedScope], saveFilters, { deep: true })
  const workspaces = ref<Record<string, { context: Context; snapshot: Snapshot }>>({})
  const closedMilestones = ref<Record<string, ClosedMilestones>>({})
  const issueOrders = ref<Record<string, IssueOrders>>({})
  function preferenceKey(repository: Repository, name = 'closed-milestones') {
    return `gitea-task-flow.${name}.` + JSON.stringify([config.value?.baseUrl, user.value?.id, repository.id, repository.full_name])
  }
  function issueRanks(group: TreeNode): IssueRanks | undefined {
    return issueOrders.value[group.repo || context.value?.repo || '']?.[group.key]
  }
  function setIssueOrder(group: TreeNode, ranks: IssueRanks = {}) {
    const repo = group.repo || context.value?.repo
    if (!repo || group.kind !== 'milestone' || !workspaces.value[repo]) return
    const orders = { ...issueOrders.value[repo] }
    if (Object.keys(ranks).length) orders[group.key] = ranks
    else delete orders[group.key]
    issueOrders.value[repo] = orders
    const key = preferenceKey(workspaces.value[repo].snapshot.repository, 'issue-order')
    try {
      if (Object.keys(orders).length) localStorage.setItem(key, JSON.stringify(orders))
      else localStorage.removeItem(key)
    } catch { throw new Error('顺序已调整，但无法保存到本机，重启后将恢复上次保存的顺序。') }
  }
  function restoreMilestones(repository: Repository): ClosedMilestones {
    try {
      const groups = JSON.parse(localStorage.getItem(preferenceKey(repository)) || '{}')
      return Object.fromEntries(Object.entries(groups).filter(([project, ids]) => /^\d+$/.test(project) &&
        Array.isArray(ids) && ids.every(id => Number.isSafeInteger(id) && id >= 0))) as ClosedMilestones
    } catch { return {} }
  }
  async function loadClosedGroups(target: Context, groups: ClosedMilestones = {}) {
    const issues: Issue[] = []
    for (const milestone of new Set(Object.values(groups).flat())) {
      const closed = unwrap(await window.taskflow.closedMilestoneIssues(plain(target), milestone))
      for (const item of closed) {
        if (inClosedMilestone(item, groups)) issues.push(item)
      }
    }
    return issues
  }
  function appendClosed(list: Issue[], closed: Issue[]) {
    if (!closed.length) return
    const existing = new Set(list.map(item => item.number))
    for (const item of closed) if (!existing.has(item.number)) {
      list.push(item)
      existing.add(item.number)
    }
  }
  async function toggleClosedMilestone(repo: string, project: number, milestone: number): Promise<void> {
    const workspace = workspaces.value[repo]
    if (!workspace || busy.value) return
    const groups = { ...closedMilestones.value[repo] }
    const previous = groups[project] || []
    const enable = !previous.includes(milestone)
    groups[project] = enable ? [...previous, milestone] : previous.filter(id => id !== milestone)
    if (!groups[project].length) delete groups[project]
    const token = ++snapshotRevision
    busy.value = true
    try {
      if (loadedScope.value.state === 'open') {
        if (enable) {
          const closed = await loadClosedGroups(workspace.context, { [project]: [milestone] })
          if (token !== snapshotRevision) return
          appendClosed(workspace.snapshot.issues, closed)
        } else {
          workspace.snapshot.issues = workspace.snapshot.issues.filter(item => item.state !== 'closed' || inClosedMilestone(item, groups))
        }
      }
      closedMilestones.value[repo] = groups
      try {
        const key = preferenceKey(workspace.snapshot.repository)
        if (Object.keys(groups).length) localStorage.setItem(key, JSON.stringify(groups))
        else localStorage.removeItem(key)
      } catch { throw new Error('显示状态已更新，但无法保存到本机。') }
    } finally { if (token === snapshotRevision) busy.value = false }
  }
  const localChanges = ref<Record<string, IssueChanges>>({})
  const changeError = ref('')
  const changeWarning = computed(() => [changeError.value, ...Object.entries(localChanges.value).filter(([, value]) => value.warning).map(([repo, value]) => `${repo}：${value.warning}`)].filter(Boolean).join('；'))
  const detailRepo = ref('')
  const detailWorkspace = computed(() => workspaces.value[detailRepo.value])
  const detailContext = computed(() => detailRepo.value ? detailWorkspace.value?.context : context.value)
  const detailSnapshot = computed(() => detailRepo.value ? detailWorkspace.value?.snapshot : snapshot.value)
  const canEditDetail = computed(() => !!detailSnapshot.value && !detailSnapshot.value.repository.archived)
  function mergeChanges(repo: string, value?: IssueChanges): void {
    if (value && value.revision >= (localChanges.value[repo]?.revision ?? -1)) localChanges.value[repo] = value
  }
  async function syncIssueChanges(requestedContext: Context): Promise<void> {
    const token = revision
    try {
      const result = unwrap(await window.taskflow.issueChanges(plain(requestedContext)))
      if (token === revision) { mergeChanges(requestedContext.repo, result); changeError.value = '' }
    } catch (error) {
      if (token === revision) changeError.value = `操作已成功，但无法读取本地变更记录：${(error as Error).message}`
    }
  }
  function activate(repo: string): void {
    const workspace = workspaces.value[repo]
    if (!workspace || context.value?.repo === repo) return
    if (!detailRepo.value) clearDetail()
    context.value = workspace.context; snapshot.value = workspace.snapshot
  }
  let revision = 0, detailRevision = 0, snapshotRevision = 0
  const canWrite = computed(() => !!snapshot.value && !snapshot.value.repository.archived)
  function clearDetail(): void { detailRevision++; issue.value = undefined; comments.value = []; changes.value = []; timelineWarning.value = undefined; detailLoading.value = false }
  function clear(): void {
    saveFilters()
    issueOrders.value = {}
    filterKey = undefined; filterWarning.value = ''; Object.assign(filters, defaultFilters())
    detailRepo.value = ''; clearDetail(); workspaces.value = {}; closedMilestones.value = {}; localChanges.value = {}; changeError.value = ''; revision++; detailRevision++; snapshotRevision++; issueState.value = 'open'; issueRange.value = recentIssueRange(); loadedScope.value = { state: 'open', range: plain(issueRange.value) }; context.value = undefined; snapshot.value = undefined; issue.value = undefined; comments.value = []; stale.value = false; syncedAt.value = ''; detailLoading.value = false; busy.value = false
  }
  async function select(repo: string): Promise<void> {
    clear(); const token = revision; busy.value = true
    try {
      const loaded: Record<string, Workspace> = {}
      let historyError: unknown
      const names = config.value?.selectedRepositories || [repo]
      const key = config.value && user.value ? 'gitea-task-flow.filters.' + JSON.stringify([config.value.baseUrl, user.value.id, [...names].sort()]) : undefined
      const saved = readWorkspaceFilters(key)
      const { state, range } = saved.scope
      for (const name of names) {
        const workspace = unwrap(await window.taskflow.selectRepository(name, state, state === 'open' ? undefined : range))
        if (token !== revision) return
        mergeChanges(name, workspace.snapshot.localChanges)
        loaded[name] = workspace
        issueOrders.value[name] = readIssueOrders(preferenceKey(workspace.snapshot.repository, 'issue-order'))
        const groups = restoreMilestones(workspace.snapshot.repository)
        closedMilestones.value[name] = groups
        try { if (state === 'open') appendClosed(workspace.snapshot.issues, await loadClosedGroups(workspace.context, groups)) }
        catch (error) { historyError = error }
        if (token !== revision) return
      }
      workspaces.value = loaded; activate(loaded[repo] ? repo : Object.keys(loaded)[0]); syncedAt.value = new Date().toLocaleTimeString('zh-CN')
      issueState.value = state; issueRange.value = range; loadedScope.value = saved.scope
      Object.assign(filters, saved.filters)
      filterKey = key
      saveFilters()
      if (historyError) throw new Error(`已关闭工作加载失败：${(historyError as Error).message}`)
    } finally { if (token === revision) busy.value = false }
  }
  async function refresh(state: IssueState = issueState.value, range: IssueDateRange = issueRange.value): Promise<void> {
    if (!context.value) return
    const token = ++snapshotRevision, repoToken = revision; busy.value = true; issueState.value = state
    const requestedRange = plain(range); issueRange.value = requestedRange
    const issuesOnly = state !== loadedScope.value.state || (state !== 'open' && (requestedRange.since !== loadedScope.value.range.since || requestedRange.before !== loadedScope.value.range.before))
    const current = () => token === snapshotRevision && repoToken === revision
    try {
      const nextWorkspaces: typeof workspaces.value = {}
      const sources = Object.keys(workspaces.value).length ? workspaces.value : { [context.value.repo]: { context: context.value, snapshot: snapshot.value! } }
      for (const [name, workspace] of Object.entries(sources)) {
        const next = unwrap(await window.taskflow.refresh(plain(workspace.context), state, state === 'open' ? undefined : requestedRange, issuesOnly))
        if (!current()) return
        if (state === 'open' && closedMilestones.value[name]) {
          appendClosed(next.issues, await loadClosedGroups(workspace.context, closedMilestones.value[name]))
          if (!current()) return
        }
        mergeChanges(name, next.localChanges)
        nextWorkspaces[name] = { context: workspace.context, snapshot: next }
      }
      if (!current()) return
      workspaces.value = nextWorkspaces; snapshot.value = nextWorkspaces[context.value.repo].snapshot; loadedScope.value = { state, range: requestedRange }; stale.value = false; syncedAt.value = new Date().toLocaleTimeString('zh-CN')
    } catch (error) { if (current()) { stale.value = true; issueState.value = loadedScope.value.state; issueRange.value = plain(loadedScope.value.range); throw error } }
    finally { if (current()) busy.value = false }
  }
  async function clearFilters(): Promise<void> {
    if (busy.value || !context.value) return
    const token = revision, range = recentIssueRange()
    if (issueState.value !== 'open') {
      await refresh('open', range)
      if (token !== revision || loadedScope.value.state !== 'open' || busy.value) return
    } else {
      issueRange.value = range
      loadedScope.value = { state: 'open', range }
    }
    Object.assign(filters, defaultFilters())
  }
  async function resetIssueChanges(): Promise<void> {
    if (!context.value || busy.value) throw new UiError('BUSY', '请等待当前加载完成后再清理。')
    const token = ++snapshotRevision, repoToken = revision
    const current = () => token === snapshotRevision && repoToken === revision
    busy.value = true
    try {
      const loaded = unwrap(await window.taskflow.resetIssueChanges(plain(context.value)))
      if (!current()) throw new UiError('CANCELLED', '当前工作区已切换，此次清理结果已忽略。')
      for (const workspace of loaded) {
        mergeChanges(workspace.context.repo, workspace.snapshot.localChanges)
        // Keep historical state/date filters and the currently open detail or draft intact.
        if (loadedScope.value.state === 'open') {
          const previous = workspaces.value[workspace.context.repo]
          if (previous) appendClosed(workspace.snapshot.issues, previous.snapshot.issues.filter(item => item.state === 'closed'))
          workspaces.value[workspace.context.repo] = workspace
        }
      }
      if (loadedScope.value.state === 'open') {
        snapshot.value = workspaces.value[context.value.repo].snapshot
        stale.value = false; syncedAt.value = new Date().toLocaleTimeString('zh-CN')
      }
      changeError.value = ''
    } finally { if (current()) busy.value = false }
  }
  async function selectIssue(number: number, acknowledge = false, keepCurrent = false): Promise<void> {
    if (!detailContext.value) return
    if (!keepCurrent || issue.value?.number !== number) clearDetail()
    const token = ++detailRevision, repoToken = revision; detailLoading.value = true
    const requestedContext = plain(detailContext.value)
    const requestedSnapshot = detailSnapshot.value
    try {
      const detail = unwrap(await window.taskflow.detail(requestedContext, number))
      if (token !== detailRevision || repoToken !== revision) return
      issue.value = detail.issue; changes.value = detail.changes; timelineWarning.value = detail.timelineWarning
      if (detailSnapshot.value === requestedSnapshot) acceptComments(detail.comments)
      else comments.value = detail.comments
      detailLoading.value = false
      await nextTick()
      if (acknowledge && detail.changeToken && token === detailRevision && repoToken === revision) {
        try {
          const result = unwrap(await window.taskflow.ackIssueChanges(requestedContext, number, detail.changeToken))
          if (repoToken === revision) { mergeChanges(requestedContext.repo, result); changeError.value = '' }
        } catch (error) {
          if (repoToken === revision) changeError.value = `无法确认工作内容已读：${(error as Error).message}`
        }
      }
    } finally { if (token === detailRevision) detailLoading.value = false }
  }
  function acceptIssue(value: Issue, select = true, target = detailContext.value): void {
    if (!target) return
    const sameRepo = detailContext.value?.repo === target.repo && detailContext.value.generation === target.generation
    if (sameRepo && issue.value?.number === value.number && value.assets === undefined && issue.value.assets) value = { ...value, assets: issue.value.assets }
    const list = workspaces.value[target.repo]?.snapshot ?? (sameRepo ? detailSnapshot.value : undefined)
    if (sameRepo && select && issue.value?.number !== value.number) clearDetail()
    if (sameRepo && (select || issue.value?.number === value.number)) issue.value = value
    if (list) {
      const index = list.issues.findIndex(i => i.number === value.number)
      const showClosed = loadedScope.value.state === 'open' && value.state === 'closed' && inClosedMilestone(value, closedMilestones.value[target.repo])
      if ((loadedScope.value.state !== 'all' && value.state !== loadedScope.value.state && !showClosed) || (loadedScope.value.state !== 'open' && !inIssueRange(value.updated_at, loadedScope.value.range))) { if (index >= 0) list.issues.splice(index, 1) }
      else if (index >= 0) list.issues[index] = value
      else list.issues.unshift(value)
    }
  }
  function acceptComments(value: Comment[]): void {
    if (!issue.value) return
    comments.value = value
    issue.value.comments = value.length
    const listed = detailSnapshot.value?.issues.find(item => item.number === issue.value!.number)
    if (listed) {
      listed.comments = value.length
      localCommentFields.set(listed, commentSearchFields(value))
    }
  }
  async function uploadAttachment(target: Context, number: number, file: AttachmentUpload) {
    const asset = unwrap(await window.taskflow.uploadIssueAttachment(target, number, file))
    const workspace = workspaces.value[target.repo]
    if (workspace?.context.generation === target.generation) {
      const items = workspace.snapshot.issues
      const index = items.findIndex(item => item.number === number)
      if (index >= 0) {
        const item = items[index]
        items[index] = { ...item, assets: item.assets ? [...item.assets, asset] : undefined }
      }
    }
    if (detailContext.value?.generation === target.generation && detailContext.value.repo === target.repo && issue.value?.number === number && issue.value.assets) {
      issue.value.assets = [...issue.value.assets, asset]
    }
    return asset
  }
  function acceptLabel(value: Label): void {
    if (snapshot.value) {
      const index = snapshot.value.labels.findIndex(label => label.id === value.id)
      if (index >= 0) snapshot.value.labels[index] = value; else snapshot.value.labels.push(value)
      for (const item of snapshot.value.issues) item.labels = (item.labels || []).map(label => label.id === value.id ? value : label)
    }
    if (issue.value && detailContext.value?.repo === context.value?.repo) issue.value.labels = (issue.value.labels || []).map(label => label.id === value.id ? value : label)
  }
  return { filters, clearFilters, filterWarning, detailRepo, detailContext, detailSnapshot, canEditDetail, workspaces, closedMilestones, toggleClosedMilestone, issueOrders, issueRanks, setIssueOrder, localChanges, changeWarning, syncIssueChanges, activate, user, repositories, config, context, snapshot, issue, comments, changes, timelineWarning, busy, detailLoading, stale, syncedAt, issueState, issueRange, loadedScope, canWrite, clear, clearDetail, select, refresh, resetIssueChanges, selectIssue, acceptIssue, acceptLabel, uploadAttachment, acceptComments, localCommentFields }
})

