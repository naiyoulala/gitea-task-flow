import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import type { Comment, Context, Issue, PublicConfig, Repository, Result, Snapshot, User } from '../../shared/types'

export class UiError extends Error { constructor(public code: string, message: string) { super(message) } }
export function unwrap<T>(result: Result<T>): T { if (!result.ok) throw new UiError(result.error.code, result.error.message); return result.data }
export function plain<T>(value: T): T { return JSON.parse(JSON.stringify(value)) as T }
export const useWorkspace = defineStore('workspace', () => {
  const user = ref<User>(), repositories = ref<Repository[]>([]), config = ref<PublicConfig>()
  const context = ref<Context>(), snapshot = ref<Snapshot>(), issue = ref<Issue>(), comments = ref<Comment[]>([])
  const busy = ref(false), detailLoading = ref(false), stale = ref(false), syncedAt = ref('')
  let revision = 0, detailRevision = 0
  const canWrite = computed(() => !!snapshot.value && !snapshot.value.repository.archived)
  function clearDetail(): void { detailRevision++; issue.value = undefined; comments.value = []; detailLoading.value = false }
  function clear(): void { revision++; detailRevision++; context.value = undefined; snapshot.value = undefined; issue.value = undefined; comments.value = []; stale.value = false; syncedAt.value = ''; detailLoading.value = false }
  async function select(repo: string): Promise<void> {
    clear(); const token = revision; busy.value = true
    try {
      const workspace = unwrap(await window.taskflow.selectRepository(repo))
      if (token !== revision) return
      context.value = workspace.context; snapshot.value = workspace.snapshot; syncedAt.value = new Date().toLocaleTimeString('zh-CN')
    } finally { if (token === revision) busy.value = false }
  }
  async function refresh(): Promise<void> {
    if (!context.value) return
    const token = revision; busy.value = true
    try {
      const next = unwrap(await window.taskflow.refresh(plain(context.value)))
      if (token !== revision) return
      snapshot.value = next; stale.value = false; syncedAt.value = new Date().toLocaleTimeString('zh-CN')
    } catch (error) { if (token === revision) stale.value = true; throw error }
    finally { if (token === revision) busy.value = false }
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
  function acceptIssue(value: Issue): void {
    issue.value = value
    if (snapshot.value) { const index = snapshot.value.issues.findIndex(i => i.number === value.number); if (index >= 0) snapshot.value.issues[index] = value; else snapshot.value.issues.unshift(value) }
  }
  return { user, repositories, config, context, snapshot, issue, comments, busy, detailLoading, stale, syncedAt, canWrite, clear, clearDetail, select, refresh, selectIssue, acceptIssue }
})
