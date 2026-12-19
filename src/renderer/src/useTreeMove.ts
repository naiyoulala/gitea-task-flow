import { onBeforeUnmount, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { issueMoveInput } from '../../shared/issueMove'
import type { Issue, TreeNode, Workspace } from '../../shared/types'
import { reorderIssues } from './issueOrder'
import { plain, UiError, unwrap, useWorkspace } from './store'

export function useTreeMove(options: {
  disabled: () => boolean
  prepare: () => Promise<boolean>
  busy: (value: boolean) => void
  getNode: (key: string) => TreeNode | undefined
  getParent: (key: string) => TreeNode | undefined
  expand: (key: string) => void
  moved: (source: TreeNode, target: TreeNode, issue: Issue) => void
}) {
  const store = useWorkspace()
  const dropHint = ref<{ key: string; position: 'inside' | 'before' | 'after' }>()
  let drag: { workspace: Workspace; source: TreeNode; issue: Issue; group: TreeNode; from: number } | undefined
  let expandTimer: ReturnType<typeof setTimeout> | undefined
  const workspaceFor = (node: TreeNode) => store.workspaces[node.repo || store.context?.repo || '']
  function draggable(node: TreeNode) {
    return node.kind === 'issue' && !options.disabled() && workspaceFor(node)?.snapshot.repository.archived === false
  }
  function clearTarget() {
    clearTimeout(expandTimer)
    dropHint.value = undefined
  }
  function cancel() {
    clearTarget()
    drag = undefined
  }
  watch(options.disabled, disabled => { if (disabled) cancel() })
  onBeforeUnmount(cancel)

  function start(event: DragEvent, source: TreeNode) {
    cancel()
    const workspace = workspaceFor(source)
    const issue = workspace?.snapshot.issues.find(item => item.id === source.issueId && item.number === source.issueNumber)
    const group = options.getParent(source.key)
    const from = group?.children?.findIndex(row => row.key === source.key) ?? -1
    if (!event.dataTransfer || !draggable(source) || !issue || !group || from < 0) { event.preventDefault(); return }
    drag = { workspace, source, issue: plain(issue), group, from }
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('application/x-taskflow-issue', source.key)
  }
  function destination(event: DragEvent) {
    if (!drag || !event.dataTransfer?.types.includes('application/x-taskflow-issue')) return
    const { workspace, source, issue, group, from } = drag
    const row = (event.target as Element).closest<HTMLElement>('[role="treeitem"]')
    if (!row?.dataset.key) return
    const target = options.getNode(row.dataset.key)
    if (!target || workspaceFor(source) !== workspace || !draggable(source)) return
    if (target.kind === 'issue') {
      const index = group.children!.findIndex(item => item.key === target.key)
      if (index < 0 || index === from) return
      const { top, height } = row.getBoundingClientRect()
      const offset = event.clientY - top - height / 2
      // A drop at the centre moves past the target in the direction of travel.
      const after = Math.abs(offset) <= 2 ? from < index : offset > 0
      const to = index + Number(after) - Number(from < index)
      if (to === from) return
      return { target, position: after ? 'after' as const : 'before' as const, to }
    }
    const input = issueMoveInput(workspace, issue, source, target)
    if (input) return { target, position: 'inside' as const, input }
  }
  function over(event: DragEvent) {
    if (!drag || !event.dataTransfer) return
    event.stopPropagation()
    const move = destination(event)
    event.dataTransfer.dropEffect = move ? 'move' : 'none'
    if (move) event.preventDefault()
    if (dropHint.value?.key === move?.target.key && dropHint.value?.position === move?.position) return
    clearTarget()
    if (!move) return
    dropHint.value = { key: move.target.key, position: move.position }
    if (move.target.kind === 'project') expandTimer = setTimeout(() => options.expand(move.target.key), 550)
  }
  function leave(event: DragEvent) {
    if (!(event.relatedTarget instanceof Node && (event.currentTarget as Element).contains(event.relatedTarget))) clearTarget()
  }
  async function drop(event: DragEvent) {
    if (!drag) return
    event.preventDefault()
    event.stopPropagation()
    const { workspace, source, issue, group, from } = drag
    const move = destination(event)
    cancel()
    if (!move) return
    if (move.position !== 'inside') {
      try { store.setIssueOrder(group, reorderIssues(group.children!, store.issueRanks(group), from, move.to, workspace.snapshot)) }
      catch (error) { ElMessage.warning((error as Error).message) }
      return
    }
    if (!await options.prepare() || workspaceFor(source) !== workspace || !draggable(source)) return
    const context = plain(workspace.context)
    const current = () => store.workspaces[context.repo]?.context.generation === context.generation
    options.busy(true)
    try {
      const saved = unwrap(await window.taskflow.saveIssue(context, move.input, issue))
      if (!current()) return
      store.acceptIssue(saved, false, context)
      options.moved(source, move.target, saved)
      ElMessage.success(`#${saved.number} 已移至「${move.target.label}」`)
      await store.syncIssueChanges(context)
      if (current() && store.detailContext?.repo === context.repo && store.issue?.number === saved.number) {
        try { await store.selectIssue(saved.number, false, true) }
        catch { if (current()) ElMessage.warning('已移动，但详情刷新失败，请刷新后核对。') }
      }
    } catch (error) {
      if (!current()) return
      if (error instanceof UiError && error.code === 'CONFLICT') ElMessage.warning('工作内容已被修改，请刷新后再移动。')
      else ElMessage.error(`移动失败：${(error as Error).message}`)
    } finally { options.busy(false) }
  }
  return { draggable, dropHint, start, over, leave, drop, cancel }
}
