import { defineStore } from 'pinia'
import { computed, nextTick, ref, shallowReactive } from 'vue'
import { commentSearchFields } from '../../shared/issueSearch'
import { inIssueRange, recentIssueRange } from '../../shared/issueRange'
import type { AttachmentUpload, Comment, Context, Issue, IssueChanges, IssueDateRange, IssueState, Label, PublicConfig, Repository, Result, Snapshot, TimelineEvent, User } from '../../shared/types'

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
  let loadedRange = plain(issueRange.value)
  const workspaces = ref<Record<string, { context: Context; snapshot: Snapshot }>>({})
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
  let revision = 0, detailRevision = 0, snapshotRevision = 0, loadedState: IssueState = 'open'
  const canWrite = computed(() => !!snapshot.value && !snapshot.value.repository.archived)
  function clearDetail(): void { detailRevision++; issue.value = undefined; comments.value = []; changes.value = []; timelineWarning.value = undefined; detailLoading.value = false }
  function clear(): void { detailRepo.value = ''; clearDetail(); workspaces.value = {}; localChanges.value = {}; changeError.value = ''; revision++; detailRevision++; snapshotRevision++; issueState.value = loadedState = 'open'; issueRange.value = recentIssueRange(); loadedRange = plain(issueRange.value); context.value = undefined; snapshot.value = undefined; issue.value = undefined; comments.value = []; stale.value = false; syncedAt.value = ''; detailLoading.value = false; busy.value = false }
  async function select(repo: string): Promise<void> {
    clear(); workspaces.value = {}; const token = revision; busy.value = true
    try {
      const loaded: typeof workspaces.value = {}
      for (const name of config.value?.selectedRepositories || [repo]) {
        const workspace = unwrap(await window.taskflow.selectRepository(name, issueState.value))
        if (token !== revision) return
        mergeChanges(name, workspace.snapshot.localChanges)
        loaded[name] = workspace
      }
      workspaces.value = loaded; activate(loaded[repo] ? repo : Object.keys(loaded)[0]); syncedAt.value = new Date().toLocaleTimeString('zh-CN')
    } finally { if (token === revision) busy.value = false }
  }
  async function refresh(state: IssueState = issueState.value, range: IssueDateRange = issueRange.value): Promise<void> {
    if (!context.value) return
    const token = ++snapshotRevision, repoToken = revision; busy.value = true; issueState.value = state
    const requestedRange = plain(range); issueRange.value = requestedRange
    const issuesOnly = state !== loadedState || (state !== 'open' && (requestedRange.since !== loadedRange.since || requestedRange.before !== loadedRange.before))
    const current = () => token === snapshotRevision && repoToken === revision
    try {
      const nextWorkspaces: typeof workspaces.value = {}
      const sources = Object.keys(workspaces.value).length ? workspaces.value : { [context.value.repo]: { context: context.value, snapshot: snapshot.value! } }
      for (const [name, workspace] of Object.entries(sources)) {
        const next = unwrap(await window.taskflow.refresh(plain(workspace.context), state, state === 'open' ? undefined : requestedRange, issuesOnly))
        if (!current()) return
        mergeChanges(name, next.localChanges)
        nextWorkspaces[name] = { context: workspace.context, snapshot: next }
      }
      if (!current()) return
      workspaces.value = nextWorkspaces; snapshot.value = nextWorkspaces[context.value.repo].snapshot; loadedState = state; loadedRange = requestedRange; stale.value = false; syncedAt.value = new Date().toLocaleTimeString('zh-CN')
    } catch (error) { if (current()) { stale.value = true; issueState.value = loadedState; issueRange.value = plain(loadedRange); throw error } }
    finally { if (current()) busy.value = false }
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
        if (loadedState === 'open') workspaces.value[workspace.context.repo] = workspace
      }
      if (loadedState === 'open') {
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
    const list = workspaces.value[target.repo]?.snapshot ?? (sameRepo ? detailSnapshot.value : undefined)
    if (sameRepo && select && issue.value?.number !== value.number) clearDetail()
    if (sameRepo && (select || issue.value?.number === value.number)) issue.value = value
    if (list) {
      const index = list.issues.findIndex(i => i.number === value.number)
      if ((loadedState !== 'all' && value.state !== loadedState) || (loadedState !== 'open' && !inIssueRange(value.updated_at, loadedRange))) { if (index >= 0) list.issues.splice(index, 1) }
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
  return { detailRepo, detailContext, detailSnapshot, canEditDetail, workspaces, localChanges, changeWarning, syncIssueChanges, activate, user, repositories, config, context, snapshot, issue, comments, changes, timelineWarning, busy, detailLoading, stale, syncedAt, issueState, issueRange, canWrite, clear, clearDetail, select, refresh, resetIssueChanges, selectIssue, acceptIssue, acceptLabel, uploadAttachment, acceptComments, localCommentFields }
})

