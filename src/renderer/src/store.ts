import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { inIssueRange, recentIssueRange } from '../../shared/issueRange'
import type { Comment, Context, Issue, IssueDateRange, IssueState, Label, PublicConfig, Repository, Result, Snapshot, TimelineEvent, User } from '../../shared/types'

export class UiError extends Error { constructor(public code: string, message: string) { super(message) } }
export function unwrap<T>(result: Result<T>): T { if (!result.ok) throw new UiError(result.error.code, result.error.message); return result.data }
export function plain<T>(value: T): T { return JSON.parse(JSON.stringify(value)) as T }
export const useWorkspace = defineStore('workspace', () => {
  const user = ref<User>(), repositories = ref<Repository[]>([]), config = ref<PublicConfig>()
  const context = ref<Context>(), snapshot = ref<Snapshot>(), issue = ref<Issue>(), comments = ref<Comment[]>([])
  const changes = ref<TimelineEvent[]>([]), timelineWarning = ref<string>()
  const busy = ref(false), detailLoading = ref(false), stale = ref(false), syncedAt = ref('')
  const issueState = ref<IssueState>('open')
  const issueRange = ref<IssueDateRange>(recentIssueRange())
  let loadedRange = plain(issueRange.value)
  const workspaces = ref<Record<string, { context: Context; snapshot: Snapshot }>>({})
  function activate(repo: string): void {
    const workspace = workspaces.value[repo]
    if (!workspace || context.value?.repo === repo) return
    clearDetail(); context.value = workspace.context; snapshot.value = workspace.snapshot
  }
  let revision = 0, detailRevision = 0, snapshotRevision = 0, loadedState: IssueState = 'open'
  const canWrite = computed(() => !!snapshot.value && !snapshot.value.repository.archived)
  function clearDetail(): void { detailRevision++; issue.value = undefined; comments.value = []; changes.value = []; timelineWarning.value = undefined; detailLoading.value = false }
  function clear(): void { clearDetail(); workspaces.value = {}; revision++; detailRevision++; snapshotRevision++; issueState.value = loadedState = 'open'; issueRange.value = recentIssueRange(); loadedRange = plain(issueRange.value); context.value = undefined; snapshot.value = undefined; issue.value = undefined; comments.value = []; stale.value = false; syncedAt.value = ''; detailLoading.value = false; busy.value = false }
  async function select(repo: string): Promise<void> {
    clear(); workspaces.value = {}; const token = revision; busy.value = true
    try {
      const loaded: typeof workspaces.value = {}
      for (const name of config.value?.selectedRepositories || [repo]) {
        const workspace = unwrap(await window.taskflow.selectRepository(name, issueState.value))
        if (token !== revision) return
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
        nextWorkspaces[name] = { context: workspace.context, snapshot: next }
      }
      if (!current()) return
      workspaces.value = nextWorkspaces; snapshot.value = nextWorkspaces[context.value.repo].snapshot; loadedState = state; loadedRange = requestedRange; stale.value = false; syncedAt.value = new Date().toLocaleTimeString('zh-CN')
    } catch (error) { if (current()) { stale.value = true; issueState.value = loadedState; issueRange.value = plain(loadedRange); throw error } }
    finally { if (current()) busy.value = false }
  }
  async function selectIssue(number: number): Promise<void> {
    if (!context.value) return
    clearDetail()
    const token = ++detailRevision, repoToken = revision; detailLoading.value = true
    issue.value = undefined; comments.value = []
    try {
      const detail = unwrap(await window.taskflow.detail(plain(context.value), number))
      if (token !== detailRevision || repoToken !== revision) return
      issue.value = detail.issue; comments.value = detail.comments; changes.value = detail.changes; timelineWarning.value = detail.timelineWarning
    } finally { if (token === detailRevision) detailLoading.value = false }
  }
  function acceptIssue(value: Issue, select = true): void {
    if (select && issue.value?.number !== value.number) clearDetail()
    if (select || issue.value?.number === value.number) issue.value = value
    if (snapshot.value) {
      const index = snapshot.value.issues.findIndex(i => i.number === value.number)
      if ((loadedState !== 'all' && value.state !== loadedState) || (loadedState !== 'open' && !inIssueRange(value.updated_at, loadedRange))) { if (index >= 0) snapshot.value.issues.splice(index, 1) }
      else if (index >= 0) snapshot.value.issues[index] = value
      else snapshot.value.issues.unshift(value)
    }
  }
  function acceptLabel(value: Label): void {
    if (snapshot.value) {
      const index = snapshot.value.labels.findIndex(label => label.id === value.id)
      if (index >= 0) snapshot.value.labels[index] = value; else snapshot.value.labels.push(value)
      for (const item of snapshot.value.issues) item.labels = (item.labels || []).map(label => label.id === value.id ? value : label)
    }
    if (issue.value) issue.value.labels = (issue.value.labels || []).map(label => label.id === value.id ? value : label)
  }
  return { workspaces, activate, user, repositories, config, context, snapshot, issue, comments, changes, timelineWarning, busy, detailLoading, stale, syncedAt, issueState, issueRange, canWrite, clear, clearDetail, select, refresh, selectIssue, acceptIssue, acceptLabel }
})

