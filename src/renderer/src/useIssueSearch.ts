import { computed, ref, shallowRef, triggerRef, watch, type Ref } from 'vue'
import type { Context, Issue, IssueSearchSource } from '../../shared/types'
import { plain, unwrap, useWorkspace } from './store'

export function useIssueSearch(active: Ref<boolean>) {
  const store = useWorkspace()
  const loading = ref(false), incomplete = ref(false)
  // Each snapshot owns its issue objects, including when two repositories share a number.
  // Replacing a snapshot or a locally edited issue invalidates only its own entries.
  const inFlight = {
    comments: new WeakMap<Issue, Promise<string[]>>(),
    attachments: new WeakMap<Issue, Promise<string[]>>()
  }
  const fields = shallowRef(new WeakMap<Issue, Partial<Record<IssueSearchSource, string[]>>>())
  const entries = computed(() => active.value ? Object.values(store.workspaces).flatMap(workspace =>
    workspace.snapshot.issues.filter(issue => !issue.pull_request).map(issue => ({ context: workspace.context, issue }))) : [])

  watch(entries, async (items, _, onCleanup) => {
    let current = true
    onCleanup(() => { current = false })
    const jobs: { context: Context; issue: Issue; source: IssueSearchSource }[] = []
    for (const { context, issue } of items) {
      const known = fields.value.get(issue)
      if (issue.comments !== 0 && !known?.comments && !store.localCommentFields.has(issue)) jobs.push({ context, issue, source: 'comments' })
      if (!Array.isArray(issue.assets) && !known?.attachments) jobs.push({ context, issue, source: 'attachments' })
    }
    loading.value = jobs.length > 0
    incomplete.value = false
    let next = 0, publishedAt = performance.now()
    async function worker() {
      while (current && next < jobs.length) {
        const { context, issue, source } = jobs[next++]
        let pending = inFlight[source].get(issue)
        if (!pending) {
          pending = window.taskflow.issueSearchFields(plain(context), issue.number, source).then(unwrap)
          inFlight[source].set(issue, pending)
        }
        try {
          const values = await pending
          fields.value.set(issue, { ...fields.value.get(issue), [source]: values })
          if (current && performance.now() - publishedAt >= 100) {
            triggerRef(fields)
            publishedAt = performance.now()
          }
        } catch {
          if (current) incomplete.value = true
        } finally {
          if (inFlight[source].get(issue) === pending) inFlight[source].delete(issue)
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(4, jobs.length) }, worker))
    if (current) { triggerRef(fields); loading.value = false }
  }, { immediate: true })

  function searchFields(issue: Issue): string[] {
    const item = fields.value.get(issue)
    return [...(store.localCommentFields.get(issue) || item?.comments || []), ...(item?.attachments || [])]
  }
  return { searchFields, loading, incomplete }
}
