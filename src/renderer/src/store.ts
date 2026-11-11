import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import type { Comment, Context, Issue, IssueState, Label, PublicConfig, Repository, Result, Snapshot, User } from '../../shared/types'

export class UiError extends Error { constructor(public code: string, message: string) { super(message) } }
export function unwrap<T>(result: Result<T>): T { if (!result.ok) throw new UiError(result.error.code, result.error.message); return result.data }
export function plain<T>(value: T): T { return JSON.parse(JSON.stringify(value)) as T }
export const useWorkspace = defineStore('workspace', () => {
  const user = ref<User>(), repositories = ref<Repository[]>([]), config = ref<PublicConfig>()
  const context = ref<Context>(), snapshot = ref<Snapshot>(), issue = ref<Issue>(), comments = ref<Comment[]>([])
  const busy = ref(false), detailLoading = ref(false), stale = ref(false), syncedAt = ref('')
  const issueState = ref<IssueState>('open')
  let revision = 0, detailRevision = 0, snapshotRevision = 0, loadedState: IssueState = 'open'
  const canWrite = computed(() => !!snapshot.value && !snapshot.value.repository.archived)
  function clearDetail(): void { detailRevision++; issue.value = undefined; comments.value = []; detailLoading.value = false }
  function clear(): void { revision++; detailRevision++; snapshotRevision++; issueState.value = loadedState = 'open'; context.value = undefined; snapshot.value = undefined; issue.value = undefined; comments.value = []; stale.value = false; syncedAt.value = ''; detailLoading.value = false; busy.value = false }
  async function select(repo: string): Promise<void> {
    clear(); const token = revision; busy.value = true
    try {
      const workspace = unwrap(await window.taskflow.selectRepository(repo, issueState.value))
      if (token !== revision) return
      context.value = workspace.context; snapshot.value = workspace.snapshot; syncedAt.value = new Date().toLocaleTimeString('zh-CN')
    } finally { if (token === revision) busy.value = false }
  }
  async function refresh(state: IssueState = issueState.value): Promise<void> {
    if (!context.value) return
    const token = ++snapshotRevision, repoToken = revision; busy.value = true; issueState.value = state
    const current = () => token === snapshotRevision && repoToken === revision
    try {
      const next = unwrap(await window.taskflow.refresh(plain(context.value), state))
      if (!current()) return
      snapshot.value = next; loadedState = state; stale.value = false; syncedAt.value = new Date().toLocaleTimeString('zh-CN')
    } catch (error) { if (current()) { stale.value = true; issueState.value = loadedState; throw error } }
    finally { if (current()) busy.value = false }
  }
  async function selectIssue(number: number): Promise<void> {
    if (!context.value) return
    const token = ++detailRevision, repoToken = revision; detailLoading.value = true
    issue.value = undefined; comments.value = []
    try {
      const detail = unwrap(await window.taskflow.detail(plain(context.value), number))
      if (token !== detailRevision || repoToken !== revision) return
      issue.value = detail.issue; comments.value = detail.comments
    } finally { if (token === detailRevision) detailLoading.value = false }
  }
  function acceptIssue(value: Issue, select = true): void {
    if (select || issue.value?.number === value.number) issue.value = value
    if (snapshot.value) {
      const index = snapshot.value.issues.findIndex(i => i.number === value.number)
      if (loadedState !== 'all' && value.state !== loadedState) { if (index >= 0) snapshot.value.issues.splice(index, 1) }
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
  return { user, repositories, config, context, snapshot, issue, comments, busy, detailLoading, stale, syncedAt, issueState, canWrite, clear, clearDetail, select, refresh, selectIssue, acceptIssue, acceptLabel }
})
