<script setup lang="ts">
import { computed, nextTick, onMounted, onBeforeUnmount, provide, ref, toRef, toRefs, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { Plus, Refresh, Search, Setting, Folder, Flag, Document, ArrowRight, Check, Connection, Link, CopyDocument, Edit, CircleCheck, CircleClose, ChatDotRound, DataBoard } from '@element-plus/icons-vue'
import { buildTree, dashboardGroups, filterIssues, projectOptions, type TreeFilter } from '../../shared/tree'
import { orderDirectory } from './issueOrder'
import { projectGroupIds, projectTitle, projectTitles } from '../../shared/issueProjects'
import { absoluteIssueTarget, readIssueWindow, type IssueWindowTarget } from '../../shared/issueWindow'
import type { Issue, IssueFilter, McpChangeNotice, TreeNode } from '../../shared/types'
import { useWorkspace, plain, unwrap } from './store'
import LabelFilter from './components/LabelFilter.vue'
import { assigneeSearchKeys, matchesAssignee } from '../../shared/assigneeSearch'
import { matchesText } from './textSearch'
import { inIssueRange, issueDateRange, recentIssueRange } from '../../shared/issueRange'
import { localDay } from '../../shared/dates'
import { metadataOptions, useMetadataFilter } from './repositoryMetadataFilters'
import ConnectionDialog from './components/ConnectionDialog.vue'
import IssueEditor from './components/IssueEditor.vue'
import IssueMetadata from './components/IssueMetadata.vue'
import GroupManager from './components/GroupManager.vue'
import MarkdownEditor from './components/MarkdownEditor.vue'
import MarkdownBody from './components/MarkdownBody.vue'
import IssueTimeline from './components/IssueTimeline.vue'
import ThemeSwitch from './components/ThemeSwitch.vue'
import FocusWidget from './focus/FocusWidget.vue'
import WorkTree from './components/WorkTree.vue'
import WorkDashboard from './components/WorkDashboard.vue'
import { useDetailTabs, openLinkedIssue, openAttachmentTab, type DetailTab } from './useDetailTabs'
import AttachmentPreview from './components/AttachmentPreview.vue'
import PushpinIcon from './components/PushpinIcon.vue'
import { usePanelResize } from './usePanelResize'
import { useIssueSearch } from './useIssueSearch'
import { useCommentFiles, uploadCommentFiles } from './useCommentFiles'
import AttachmentButton from './components/AttachmentButton.vue'
import OverflowToolbar from './components/OverflowToolbar.vue'

const store = useWorkspace()
const detached = readIssueWindow(location.hash)
const windowError = ref('')
const sessionEvents = new BroadcastChannel('taskflow-session')
let expired = false
sessionEvents.onmessage = async event => {
  if (event.data === 'logout' && (detached || __WEB_APP__)) {
    expired = !!detached
    reset()
    store.clear()
    store.user = undefined
    store.repositories = []
    editor.value = false
    commentDraft.value = ''
    if (detached) {
      windowError.value = '登录已退出，请从工作目录重新打开。'
      document.title = '工作内容'
    } else {
      const config = await window.taskflow.config()
      if (config.ok) store.config = config.data
    }
  }
}
const dashboard = ref(false)
const today = ref(new Date())
let dayTimer: ReturnType<typeof setInterval>
function updateDay(): void {
  const now = new Date()
  if (localDay(now) !== localDay(today.value)) today.value = now
}
watch(() => store.user, user => { dashboard.value = false; if (!user) reset() })
const workTree = ref<InstanceType<typeof WorkTree>>()
const panels = ref<HTMLElement>()
const panelResize = usePanelResize(panels)
const settings = ref(false), manager = ref(false), editor = ref(false), mutating = ref(false), booting = ref(true)
const editorDirty = ref(false), managerDirty = ref(false), settingsDirty = ref(false)
const scrollArea = ref<HTMLElement>()
const { tabs, active, fixed, show, open, openAttachment, remove, moveTab, togglePin, removeUnpinned, restore, reset, persist } = useDetailTabs(scrollArea)
const commentDraft = computed({ get: () => active.value.draft, set: value => { active.value.draft = value } })
const attachmentTabs = computed(() => tabs.value.flatMap(item => item.attachment ? [{ key: item.key, file: item.attachment }] : []))
const currentIssue = computed(() => {
  const { target, attachment } = active.value
  return attachment ? { repo: attachment.context.repo, number: attachment.number } : target
})
if (!detached) provide(openLinkedIssue, async target => { if (!pending.value && await leaveInlineEdit()) open(target) })
provide(openAttachmentTab, async file => { if (!pending.value && await leaveInlineEdit()) openAttachment(file) })
function tabTitle(item: DetailTab): string {
  if (item.attachment) return item.title
  if (!item.target) return '预览'
  const { repo, number } = item.target
  const title = (item === active.value && store.issue?.title) || item.title || store.workspaces[repo]?.snapshot.issues.find(issue => issue.number === number)?.title
  return title ? `#${number} ${title}` : `#${number}`
}
async function closeTab(item: DetailTab): Promise<void> {
  if (!pending.value && (item !== active.value || await leaveInlineEdit()) && await guardComment(item)) await remove(item)
}
const draggedTab = ref<DetailTab>(), dropTarget = ref<DetailTab>()
const draggedTabIndex = computed(() => draggedTab.value ? tabs.value.indexOf(draggedTab.value) : -1)
function endTabDrag(): void {
  draggedTab.value = undefined
  dropTarget.value = undefined
}
function startTabDrag(event: DragEvent, item: DetailTab): void {
  if (!event.dataTransfer || item === fixed.value || pending.value) { event.preventDefault(); return }
  draggedTab.value = item
  event.dataTransfer.effectAllowed = 'move'
  event.dataTransfer.setData('application/x-taskflow-tab', 'move')
}
function dragOverTab(event: DragEvent, target: DetailTab): void {
  const source = draggedTab.value
  if (!source || source === target || target === fixed.value || source.pinned !== target.pinned || pending.value) {
    dropTarget.value = undefined
    return
  }
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
  dropTarget.value = target
}
function dropTab(event: DragEvent, target: DetailTab): void {
  if (!draggedTab.value) return
  event.preventDefault()
  if (!pending.value) moveTab(draggedTab.value, target)
  endTabDrag()
}
async function tabCommand(command: string, item: DetailTab): Promise<void> {
  if (pending.value) return
  if (command === 'pin') { togglePin(item); return }
  if (command === 'close-all') {
    if (active.value !== fixed.value && !active.value.pinned && !await leaveInlineEdit()) return
    const drafts = tabs.value.filter(entry => entry !== fixed.value && !entry.pinned && entry.draft.trim())
    if (drafts.length) {
      try {
        await ElMessageBox.confirm(`待关闭的标签中有 ${drafts.length} 份未发表的评论，是否先发表？`, '未保存的评论', {
          confirmButtonText: '发表并继续', cancelButtonText: '放弃评论', distinguishCancelAndClose: true
        })
        for (const entry of drafts) if (!await postComment(entry)) return
      } catch (action) { if (action !== 'cancel') return }
    }
    await removeUnpinned()
  }
}
const commentInput = ref<InstanceType<typeof MarkdownEditor>>()
const finishCommentEdit = ref<() => Promise<boolean>>(), commentEditDirty = ref(false)
const editingComment = computed(() => !!finishCommentEdit.value)
const commentFiles = useCommentFiles(commentInput, mutating, () => active.value.files)
const editOriginal = ref<Issue>(), selectedNode = ref<TreeNode>()
const editField = ref<'title' | 'body'>()
const inlineField = computed(() => editor.value ? editField.value : undefined)
const issueEditor = ref<InstanceType<typeof IssueEditor>>()
let leavingEdit = false
async function leaveInlineEdit(): Promise<boolean> {
  if (!inlineField.value && !editingComment.value) return true
  if (leavingEdit) return false
  leavingEdit = true
  try {
    const finish = finishCommentEdit.value || issueEditor.value?.finishEditing
    const closed = finish ? await finish() : false
    if (closed) await nextTick()
    return closed
  } finally { leavingEdit = false }
}
async function switchTab(item: DetailTab): Promise<void> {
  if (item !== active.value && await leaveInlineEdit()) await show(item, true)
}
const creationTarget = ref<{ projectId?: number; milestoneId?: number }>({})
const displayName = computed(() => store.user?.full_name?.trim() || store.user?.login || '')
const activeRepository = computed(() => store.context?.repo || store.config?.repository || '')
const filters = store.filters
const { projectKeys, milestoneKeys, labelKeys, excludedLabelKeys, onlyMine, searchMode } = toRefs(filters)
const searchModes = { smart: '智能匹配', contains: '连续包含', exact: '精确匹配' } as const
const modeHelp = {
  smart: '支持缩写和按顺序跳字，例如“网连”可找到“网关连接”。',
  contains: '搜索词必须连续出现，例如“101”不能匹配“1001”。',
  exact: '整个字段必须与搜索词相同，例如搜索附件时需输入含扩展名的完整文件名。'
}
const searchTarget = computed(() => store.config && store.context &&
  absoluteIssueTarget(filters.search, store.config.baseUrl, Object.keys(store.workspaces), store.context.generation))
const { searchFields, loading: searchLoading, incomplete: searchIncomplete } = useIssueSearch(computed(() => !!filters.search.trim() && !searchTarget.value))
// Hiding empty rows must not clear the user's selection and reveal unrelated work.
// A new snapshot still prunes unavailable options as before.
const retainedGroups = ref<string[]>([])
watch([() => filters.showEmptyGroups, () => store.workspaces], ([show, current], [wasShown, previous]) => {
  retainedGroups.value = wasShown && !show && current === previous ? [...projectKeys.value, ...milestoneKeys.value] : []
})
const projects = computed(() => projectOptions(Object.values(store.workspaces), filters.showEmptyGroups ? store.loadedScope.state : undefined,
  retainedGroups.value.filter(key => projectKeys.value.includes(key))))
const selectedProjects = computed(() => projects.value.filter(project => projectKeys.value.includes(project.key)))
watch(projects, options => {
  const available = new Set(options.map(project => project.key))
  const remaining = projectKeys.value.filter(key => available.has(key))
  if (remaining.length !== projectKeys.value.length) projectKeys.value = remaining
})
const metadata = computed(() => metadataOptions(Object.values(store.workspaces), store.loadedScope, filters.showEmptyGroups,
  retainedGroups.value.filter(key => milestoneKeys.value.includes(key))))
const { index: milestoneIndex, idsFor: milestoneIdsFor } = useMetadataFilter(computed(() => metadata.value.milestones), milestoneKeys)
const labelOptions = computed(() => metadata.value.labels)
const { index: labelIndex, idsFor: labelIdsFor } = useMetadataFilter(labelOptions, labelKeys)
const { idsFor: excludedLabelIdsFor } = useMetadataFilter(labelOptions, excludedLabelKeys)
const assigneeQuery = ref('')
const milestoneQuery = ref('')
function filterMilestoneOptions(query: string): void { milestoneQuery.value = query }
const assigneeIndex = computed(() => (store.snapshot?.assignees || []).map(user => ({ user, keys: assigneeSearchKeys(user) })))
function filterAssignees(query: string): void { assigneeQuery.value = query }
const effectiveFilters = computed<IssueFilter>(() => ({ state: store.issueState, search: filters.search, searchMode: searchMode.value,
  deadline: filters.deadline, assignees: onlyMine.value && store.user ? [store.user.login] : filters.assignees }))
function repositoryFilters(repo: string): TreeFilter | undefined {
  const target = searchTarget.value
  if (target && target.context.repo !== repo) return
  const selected = selectedProjects.value.filter(project => project.repo === repo)
  if (selectedProjects.value.length && !selected.length) return
  const labelIds = labelIdsFor(repo), milestoneIds = milestoneIdsFor(repo)
  if ((labelKeys.value.length && !labelIds.length) || (milestoneKeys.value.length && !milestoneIds.length)) return
  return { ...effectiveFilters.value, showEmptyGroups: filters.showEmptyGroups, issueNumber: target?.number, projectIds: selected.map(project => project.projectId),
    labelIds, excludedLabelIds: excludedLabelIdsFor(repo), milestoneIds, closedMilestones: store.closedMilestones[repo] }
}
async function clearFilters(): Promise<void> {
  try { await store.clearFilters() } catch (error) { report(error) }
}
async function selectState(value: string | number | boolean | undefined): Promise<void> {
  if (mutating.value || booting.value || !['open', 'closed', 'all'].includes(String(value))) return
  try { await store.refresh(value as IssueFilter['state']) } catch (error) { report(error) }
}
const toolbarItems = computed(() => [
  { key: 'search', width: 120, label: '搜索工作内容', grow: true, active: !!filters.search.trim() },
  { key: 'state', width: 105, label: '工作状态', active: store.issueState !== 'open' },
  ...(store.issueState !== 'open' ? [{ key: 'date', width: 220, label: '更新时间范围', active: true }] : []),
  { key: 'milestone', width: 115, label: '里程碑', active: !!milestoneKeys.value.length },
  { key: 'label', width: 115, label: '标签', active: !!(labelKeys.value.length || excludedLabelKeys.value.length) },
  { key: 'assignee', width: 115, label: '负责人', active: effectiveFilters.value.assignees.length > 0 },
  { key: 'onlyMine', width: 75, active: onlyMine.value },
  { key: 'deadline', width: 115, label: '截止时间', active: !!filters.deadline }
])
const dateRange = computed(() => [new Date(store.issueRange.since), new Date(store.issueRange.before)])
const dateShortcuts = [1, 2, 3, 6, 12].map(months => ({
  text: months === 12 ? '最近1年' : `最近${months}个月`,
  value: () => { const range = recentIssueRange(months); return [new Date(range.since), new Date(range.before)] }
}))
async function selectDateRange(value: unknown): Promise<void> {
  if (mutating.value || booting.value || !Array.isArray(value) || value.length !== 2 || !value.every(date => date instanceof Date && Number.isFinite(date.getTime()))) return
  try { await store.refresh(store.issueState, issueDateRange(value[0], value[1])) } catch (error) { report(error) }
}
const tree = computed<TreeNode[]>(() => {
  const day = localDay(today.value)
  const entries = Object.entries(store.workspaces)
  if (entries.length <= 1) {
    const repo = store.context?.repo || '', filter = repositoryFilters(repo)
    return filter ? buildTree(repo, store.snapshot?.issues || [], store.snapshot?.projects || [], store.snapshot?.milestones || [], filter, day, searchFields) : []
  }
  return entries.map(([repo, workspace]) => {
    const filter = repositoryFilters(repo)
    const children = filter ? buildTree(repo, workspace.snapshot.issues, workspace.snapshot.projects, workspace.snapshot.milestones, filter, day, searchFields) : []
    const mark = (nodes: TreeNode[]) => { for (const node of nodes) { node.repo = repo; if (node.children) mark(node.children) } }
    mark(children)
    return { key: `repository:${repo}`, kind: 'repository', repo, label: repo, count: dashboardGroups(children).issues.length, projectId: 0, children } as TreeNode
  })
})
const directoryTree = computed(() => orderDirectory(tree.value, store.issueRanks))
function activateNode(node?: TreeNode): void {
  if (node?.repo && node.repo !== store.context?.repo) store.activate(node.repo)
}
const pending = computed(() => booting.value || mutating.value || store.busy)
const dirty = computed(() => editorDirty.value || managerDirty.value || settingsDirty.value || commentEditDirty.value || commentFiles.reading.value || tabs.value.some(item => item.draft.trim()))
watch(dirty, value => window.taskflow.setDirty(value))
const selectedVisible = computed(() => {
  if (!store.issue) return true
  const filter = repositoryFilters(store.detailContext?.repo || '')
  const listed = store.detailSnapshot?.issues.find(item => item.number === store.issue!.number)
  return !!filter && filterIssues([listed || store.issue], filter, undefined, searchFields).length > 0 && (store.issueState === 'open' || inIssueRange(store.issue.updated_at, store.issueRange))
})
const detailProjects = computed(() => {
  if (!store.issue) return []
  const titles = projectTitles(store.detailSnapshot?.projects || [], [store.issue])
  return projectGroupIds(store.issue).map(id => ({ id, title: projectTitle(id, titles) }))
})
const projectName = computed(() => detailProjects.value.map(project => project.title).join('、'))
function report(error: unknown): void { ElMessage.error((error as Error).message || '操作失败，请重试。') }
function date(value?: string | null): string { return value ? new Date(value).toLocaleString('zh-CN', { hour12: false }) : '—' }


async function postComment(item: DetailTab = active.value): Promise<boolean> {
  const context = item.target && !detached ? store.workspaces[item.target.repo]?.context : store.detailContext
  const number = item.target?.number ?? store.issue?.number
  if (!context || !number || mutating.value || !item.draft.trim()) return false
  mutating.value = true
  try {
    const target = plain(context)
    const viewing = () => store.detailContext?.generation === target.generation && store.detailContext.repo === target.repo && store.issue?.number === number
    if (!item.createdComment) {
      const body = item.files.withoutPending(item.draft)
      const created = unwrap(await window.taskflow.addComment(target, number, body.trim() ? body : '附件'))
      if (!tabs.value.includes(item)) return false
      if (viewing()) store.acceptComments([...store.comments, created])
      if (item.files.count(item.draft)) item.createdComment = created
      await store.syncIssueChanges(target)
    }
    if (item.createdComment) {
      const original = item.createdComment
      await uploadCommentFiles(target, number, original, item.files, toRef(item, 'draft'))
      if (item.draft !== original.body) {
        const saved = unwrap(await window.taskflow.editComment(target, number, original.id, original.body, item.draft))
        if (!tabs.value.includes(item)) return false
        if (viewing()) store.acceptComments(store.comments.map(comment => comment.id === saved.id ? saved : comment))
      }
    }
    clearCommentDraft(item)
    ElMessage.success('评论已发表')
    return true
  } catch (error) {
    if (item.createdComment) ElMessage.error(`评论已创建，草稿已保留。可继续提交同一条评论。${(error as Error).message}`)
    else report(error)
    return false
  }
  finally { mutating.value = false }
}
function clearCommentDraft(item: DetailTab): void {
  item.draft = ''
  item.files.clear()
  item.createdComment = undefined
}
async function guardComment(item: DetailTab = active.value): Promise<boolean> {
  if (commentFiles.reading.value) return false
  if (!item.draft.trim()) { clearCommentDraft(item); return true }
  try { await ElMessageBox.confirm('还有未发表的评论，是否先发表？', '未保存的评论', { confirmButtonText: '发表并继续', cancelButtonText: '放弃评论', distinguishCancelAndClose: true }); return await postComment(item) }
  catch (action) { if (action === 'cancel') { clearCommentDraft(item); return true }; return false }
}
async function afterConnect(): Promise<void> {
  reset()
  selectedNode.value = undefined; commentDraft.value = ''
  if (!store.config?.repository) return
  booting.value = true
  try {
    await store.select(store.config.repository)
    await restore()
    const target = fixed.value.target
    if (target) {
      await nextTick()
      selectedNode.value = await workTree.value?.revealIssue(target.number)
    }
  } catch (error) { report(error) }
  finally { booting.value = false }
}
let refreshing = false
async function loadDetachedIssue(): Promise<void> {
  if (!detached || expired) return
  windowError.value = ''
  store.context = detached.context
  fixed.value.target = { repo: detached.context.repo, number: detached.number }
  try {
    const metadata = unwrap(await window.taskflow.issueWindowMetadata(detached.context))
    if (expired) return
    store.snapshot = { ...metadata, issues: [] }
    await store.selectIssue(detached.number)
    if (store.issue) document.title = `#${detached.number} ${store.issue.title} · ${detached.context.repo}`
  } catch (error) {
    if (!expired) { store.clearDetail(); windowError.value = (error as Error).message || '工作内容加载失败。' }
  }
}
async function refresh(): Promise<void> {
  if (editor.value || (editingComment.value && !await leaveInlineEdit())) return
  if (detached) {
    if (refreshing || pending.value) return
    refreshing = true
    try { await loadDetachedIssue() } finally { refreshing = false }
    return
  }
  if (refreshing || pending.value || !store.user || !activeRepository.value) return
  refreshing = true
  try {
    if (!await guardComment()) return
    if (!store.context) await store.select(activeRepository.value)
    else {
      if (scrollArea.value) active.value.scroll = scrollArea.value.scrollTop
      await store.refresh()
      if (active.value.target) await show(active.value)
    }
  } catch (error) { report(error) }
  finally { refreshing = false }
}
function refreshShortcut(event: KeyboardEvent): void {
  if (event.key !== 'F5' || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return
  event.preventDefault()
  if (event.repeat || settings.value || manager.value || editor.value || editingComment.value) return
  void refresh()
}
async function selectNode(node: TreeNode): Promise<void> {
  if (pending.value || !await leaveInlineEdit()) return
  const repo = node.repo || store.context?.repo
  const sameIssue = node.kind === 'issue' && fixed.value.target?.repo === repo && fixed.value.target?.number === node.issueNumber
  if ((active.value === fixed.value || !sameIssue) && !await guardComment(fixed.value)) return
  dashboard.value = false
  activateNode(node)
  selectedNode.value = node
  fixed.value.target = node.kind === 'issue' ? { repo: store.context!.repo, number: node.issueNumber! } : undefined
  fixed.value.scroll = 0
  await show(fixed.value, node.kind === 'issue')
}
async function selectDashboardNode(node: TreeNode): Promise<void> {
  await selectNode(node)
  if (!dashboard.value) { await nextTick(); await workTree.value?.revealIssue(node.issueNumber!) }
}
async function openSettings(): Promise<void> { if (await leaveInlineEdit() && await guardComment()) settings.value = true }
const loggingOut = ref(false)
async function logout(): Promise<void> {
  if (pending.value || loggingOut.value || !store.user) return
  loggingOut.value = true
  try {
    for (const item of tabs.value) if (!await guardComment(item)) return
    unwrap(await window.taskflow.logout())
    clipboardIssues.length = 0
    settings.value = false
    sessionEvents.postMessage('logout')
    store.clear(); store.user = undefined; store.repositories = []
    store.config = unwrap(await window.taskflow.config())
    ElMessage.success('已退出登录')
  }
  catch (error) { report(error) }
  finally { loggingOut.value = false }
}
async function createAt(node?: TreeNode): Promise<void> {
  if (pending.value || !await leaveInlineEdit() || !await guardComment(fixed.value)) return
  if (node?.repo && node.repo !== store.context?.repo) fixed.value.target = undefined
  activateNode(node)
  if (active.value !== fixed.value || !fixed.value.target) await show(fixed.value)
  if (!store.canWrite) return
  creationTarget.value = { projectId: node?.projectId, milestoneId: node?.milestoneId }
  editField.value = undefined; editOriginal.value = undefined; editor.value = true
}
async function newIssue(): Promise<void> { await treeCreate() }
async function treeCreate(node?: TreeNode): Promise<void> {
  const project = selectedProjects.value.length === 1 ? selectedProjects.value[0] : undefined
  const selected = selectedNode.value
  const selectedMatches = !selectedProjects.value.length || selectedProjects.value.some(project => selected?.projectId === project.projectId && (selected.repo || store.context?.repo) === project.repo)
  const target = selectedMatches ? selected : project ? { ...project, kind: 'project' as const, label: project.title, count: 0 } : undefined
  await createAt(node || target)
}
async function editIssue(field: 'title' | 'body'): Promise<void> {
  if (pending.value || !await leaveInlineEdit() || !store.issue || !store.canEditDetail) return
  editField.value = field
  editOriginal.value = plain(store.issue)
  editor.value = true
}
async function afterSave(issue: Issue): Promise<void> {
  const tab = active.value, context = store.detailContext
  if (!detached && !editOriginal.value) {
    fixed.value.target = { repo: store.context!.repo, number: issue.number }
    fixed.value.scroll = 0
    persist()
  }
  store.acceptIssue(issue)
  try {
    if (!detached) await store.refresh()
    if (tab !== active.value || store.issue?.number !== issue.number || store.detailContext?.repo !== context?.repo || store.detailContext?.generation !== context?.generation) return
    await store.selectIssue(issue.number, false, !!editField.value)
  } catch (error) { ElMessage.warning(`已保存，但刷新失败：${(error as Error).message}`) }
  if (active.value === fixed.value && store.issue?.number === issue.number) selectedNode.value = await workTree.value?.revealIssue(issue.number)
}
async function changeState(target = store.issue, context = store.detailContext): Promise<void> {
  if (!context || !target || pending.value || (store.workspaces[context.repo]?.snapshot ?? store.detailSnapshot)?.repository.archived) return
  const original = plain(target)
  if (store.detailContext?.repo === context.repo && store.issue?.number === original.number && (!await leaveInlineEdit() || !await guardComment())) return
  mutating.value = true
  try {
    const issue = unwrap(await window.taskflow.setIssueState(plain(context), original, original.state === 'open' ? 'closed' : 'open'))
    store.acceptIssue(issue, false, context); ElMessage.success(issue.state === 'closed' ? '工作内容已关闭' : '工作内容已重新打开')
    try { if (!detached) await store.refresh(); if (store.detailContext?.repo === context.repo && store.issue?.number === issue.number) await store.selectIssue(issue.number) } catch (error) { ElMessage.warning(`状态已保存，但刷新失败：${(error as Error).message}`) }
  } catch (error) { report(error) }
  finally { mutating.value = false }
}
async function treeChangeState(node: TreeNode): Promise<void> {
  const workspace = store.workspaces[node.repo || store.context?.repo || '']
  const target = workspace?.snapshot.issues.find(issue => issue.number === node.issueNumber)
  if (target) await changeState(target, workspace.context)
}
async function openExternal(): Promise<void> { if (store.issue) { try { unwrap(await window.taskflow.openExternal(store.issue.html_url)) } catch (error) { report(error) } } }
async function copyIssueLink(): Promise<void> {
  if (store.issue) await copyIssueUrl(store.issue.html_url)
}
async function pinPreview(): Promise<void> {
  const context = store.detailContext, number = store.issue?.number
  if (context && number && !pending.value && await leaveInlineEdit()) open({ context, number }, true)
}
async function copyDetailMcpReference(): Promise<void> {
  const issue = store.issue, repo = store.detailContext?.repo
  if (!issue || !repo) return
  try {
    unwrap(await window.taskflow.copyMcpReference({
      repo,
      project: detailProjects.value.find(project => selectedNode.value?.issueNumber === issue.number &&
        (selectedNode.value.repo || store.context?.repo) === repo && selectedNode.value.projectId === project.id) || detailProjects.value[0],
      milestone: { id: issue.milestone?.id || 0, title: issue.milestone?.title || '未分配里程碑' },
      issue: { number: issue.number, title: issue.title }
    }))
    ElMessage.success('MCP 信息已复制')
  } catch (error) { report(error) }
}
async function treeCopyLink(node: TreeNode): Promise<void> {
  const snapshot = node.repo ? store.workspaces[node.repo]?.snapshot : store.snapshot
  const issue = snapshot?.issues.find(item => item.number === node.issueNumber)
  if (!issue) { ElMessage.warning('工作内容已不在当前目录中，请刷新后重试。'); return }
  await copyIssueUrl(issue.html_url)
}
async function treeOpenTab(node: TreeNode): Promise<void> {
  const context = node.repo ? store.workspaces[node.repo]?.context : store.context
  if (!context || !node.issueNumber) return
  if (!pending.value && await leaveInlineEdit()) open({ context, number: node.issueNumber })
}
async function copyIssueUrl(url: string): Promise<void> {
  try {
    unwrap(await window.taskflow.copyIssueLink(url))
    ElMessage.success('Gitea 链接已复制')
  } catch (error) { report(error) }
}
let unsubscribeMcp: (() => void) | undefined
let unsubscribeClipboard: (() => void) | undefined
const clipboardIssues: IssueWindowTarget[] = []
watch(() => store.config?.clipboardMonitoring, enabled => { if (enabled === false) clipboardIssues.length = 0 }, { flush: 'sync' })
const notices: McpChangeNotice[] = []
let applyingNotices = false
const deferDetailChanges = computed(() => pending.value || editor.value || manager.value || editingComment.value)
const deferClipboard = computed(() => !store.context || deferDetailChanges.value || settings.value || loggingOut.value)
function openClipboardTabs(): void {
  if (deferClipboard.value) return
  for (const target of clipboardIssues.splice(0)) {
    if (store.workspaces[target.context.repo]?.context.generation !== target.context.generation) continue
    dashboard.value = false
    open(target)
  }
}
watch(deferClipboard, blocked => { if (!blocked) openClipboardTabs() })
async function applyNotices() {
  if (applyingNotices || deferDetailChanges.value || !notices.length) return
  applyingNotices = true
  const batch = notices.splice(0).filter(event => event.generation === store.context?.generation)
  try {
    const updates = batch.filter(event => !event.marksOnly)
    if (updates.length && !detached) await store.refresh()
    for (const repo of new Set(batch.flatMap(event => event.repos))) {
      const context = store.workspaces[repo]?.context ?? (store.context?.repo === repo ? store.context : undefined)
      if (context) await store.syncIssueChanges(context)
    }
    const ctx = store.detailContext, number = store.issue?.number
    if (!ctx || !number || !updates.some(e => e.repos.includes(ctx.repo) && (!e.number || e.number === number))) return
    const detail = unwrap(await window.taskflow.detail(plain(ctx), number))
    if (store.detailContext?.generation !== ctx.generation || store.detailContext.repo !== ctx.repo || store.issue?.number !== number || expired) return
    store.acceptIssue(detail.issue, false)
    store.acceptComments(detail.comments)
    store.changes = detail.changes
    store.timelineWarning = detail.timelineWarning
  } catch (error) { report(error) }
  finally { applyingNotices = false; if (notices.length && !deferDetailChanges.value) void applyNotices() }
}
watch(deferDetailChanges, blocked => { if (!blocked) void applyNotices() })
onMounted(async () => {
  if (!detached) unsubscribeClipboard = window.taskflow.onClipboardIssue(target => {
    if (store.config?.clipboardMonitoring === false) return
    clipboardIssues.push(target)
    openClipboardTabs()
  })
  unsubscribeMcp = window.taskflow.mcp?.onChange(notice => { notices.push(notice); void applyNotices() })
  dayTimer = setInterval(updateDay, 60000)
  window.addEventListener('focus', updateDay)
  window.addEventListener('keydown', refreshShortcut)
  try {
    store.config = unwrap(await window.taskflow.config())
    if (detached) { await loadDetachedIssue(); return }
    if (store.config.hasPassword) {
      const data = unwrap(await window.taskflow.connect()); store.user = data.user; store.repositories = data.repositories; store.config = data.config
      await afterConnect()
    }
  } catch (error) {
    if (detached) windowError.value = (error as Error).message
    else { report(error); settings.value = true }
  }
  finally { booting.value = false }
})
onBeforeUnmount(() => {
  unsubscribeClipboard?.()
  unsubscribeMcp?.()
  clearInterval(dayTimer)
  window.removeEventListener('focus', updateDay)
  window.removeEventListener('keydown', refreshShortcut)
  sessionEvents.close()
})
</script>

<template>
  <div class="app-shell" :class="{ 'dashboard-mode': dashboard && store.user }">
    <header v-if="!detached" class="app-header" :class="{ 'with-workspace': store.user, 'has-date-range': store.user && store.issueState !== 'open' }">
      <div class="brand"><img class="brand-icon" src="/icon.svg" alt=""/><div><strong>Gitea工作管理</strong><span>GITEA TASK FLOW</span></div></div>
      <div class="header-separator"></div>
      <OverflowToolbar v-if="store.user" :items="toolbarItems" :inert="booting || !store.context">
        <template #search="{ setPopupOpen }">
          <el-input v-model="filters.search" :disabled="booting || !store.context" clearable placeholder="搜索工作内容" title="搜索完整工作内容地址、编号、标题、正文、评论及附件文件名" class="search-input" aria-label="搜索工作内容">
            <template #prefix>
              <el-icon aria-hidden="true"><Search/></el-icon>
              <el-dropdown trigger="click" placement="bottom-start" popper-class="search-match-menu" @command="searchMode = $event" @visible-change="setPopupOpen">
                <button type="button" class="search-mode-button" aria-label="搜索匹配" :aria-description="searchModes[searchMode]" :title="`搜索匹配：${searchModes[searchMode]}`" @click.stop>{{ searchModes[searchMode][0] }}</button>
                <template #dropdown>
                  <div class="search-mode-heading">搜索匹配</div>
                  <el-dropdown-menu aria-label="搜索匹配">
                    <el-dropdown-item v-for="(label, mode) in searchModes" :key="mode" :command="mode" :aria-description="modeHelp[mode]" :aria-current="mode === searchMode">
                      <el-tooltip :content="modeHelp[mode]" placement="right" :show-after="200" :enterable="false">
                        <span class="search-mode-row"><span>{{ label }}</span><el-icon v-if="mode === searchMode" class="search-mode-check" aria-hidden="true"><Check/></el-icon></span>
                      </el-tooltip>
                    </el-dropdown-item>
                  </el-dropdown-menu>
                </template>
              </el-dropdown>
            </template>
          </el-input>
        </template>
        <template #state="{ setPopupOpen }">
        <el-select :model-value="store.issueState" :disabled="mutating || booting" class="state-select" aria-label="工作状态" @visible-change="setPopupOpen" @update:model-value="selectState"><el-option label="未关闭" value="open"/><el-option label="全部状态" value="all"/><el-option label="已关闭" value="closed"/></el-select>
        </template>
        <template #date="{ setPopupOpen }">
        <el-date-picker v-if="store.issueState !== 'open'" :model-value="dateRange" type="daterange" class="issue-date-range" :shortcuts="dateShortcuts" :clearable="false" :disabled="mutating || booting" format="YYYY-MM-DD" range-separator="至" start-placeholder="更新开始日期" end-placeholder="更新结束日期" title="按更新时间筛选" aria-label="更新时间范围" @visible-change="setPopupOpen" @update:model-value="selectDateRange"/>
        </template>
        <template #milestone="{ setPopupOpen }">
        <el-select v-model="milestoneKeys" class="milestone-select" multiple :reserve-keyword="false" collapse-tags collapse-tags-tooltip clearable filterable :filter-method="filterMilestoneOptions" @visible-change="(value: boolean) => { milestoneQuery = ''; setPopupOpen(value) }" placeholder="全部里程碑" aria-label="筛选里程碑">
          <el-option v-for="option in milestoneIndex" v-show="matchesText(option.searchKeys, milestoneQuery)" :key="option.key" :label="option.title" :value="option.key"/>
        </el-select>
        </template>
        <template #label="{ setPopupOpen, popupParent }">
          <LabelFilter v-model:included="labelKeys" v-model:excluded="excludedLabelKeys" :options="labelIndex" :popup-parent="popupParent" @visible-change="setPopupOpen"/>
        </template>
        <template #assignee="{ setPopupOpen }">
        <el-select :model-value="effectiveFilters.assignees" @update:model-value="filters.assignees = $event || []" :disabled="onlyMine" class="assignee-select" multiple :reserve-keyword="false" collapse-tags collapse-tags-tooltip clearable filterable :filter-method="filterAssignees" @visible-change="(value: boolean) => { assigneeQuery = ''; setPopupOpen(value) }" placeholder="所有负责人" aria-label="负责人"><el-option v-for="{ user: u, keys } in assigneeIndex" v-show="matchesAssignee(keys, assigneeQuery)" :key="u.login" :label="u.full_name || u.login" :value="u.login"/></el-select>
        </template>
        <template #onlyMine>
        <el-checkbox v-model="onlyMine" class="only-mine-filter">指派给我</el-checkbox>
        </template>
        <template #deadline="{ setPopupOpen }">
          <el-select v-model="filters.deadline" class="deadline-select" clearable placeholder="截止时间" aria-label="截止时间" @visible-change="setPopupOpen">
            <el-option label="所有截止日期" value="dated"/>
            <el-option label="小于7天" value="week"/>
            <el-option label="今天截止" value="today"/>
            <el-option label="已逾期" value="overdue"/>
          </el-select>
        </template>
      </OverflowToolbar>
      <span v-else class="workspace-label">团队工作空间</span>
      <div class="header-right">
        <el-tooltip v-if="store.user" content="清除所有筛选"><el-button class="clear-filters" circle :disabled="pending || !store.context" aria-label="清除所有筛选" @click="clearFilters">
          <el-icon aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M3 4h18l-7 8v3m-4 5v-8L3 4m7 16 3-2M16 16l5 5m0-5-5 5"/>
          </svg></el-icon>
        </el-button></el-tooltip>
        <el-tooltip v-if="store.user" :content="`已连接 Gitea · ${displayName}`"><span class="user-chip connected-user" :aria-label="`已连接 Gitea · ${displayName}`"><i class="sync-dot"></i><span>{{ displayName }}</span></span></el-tooltip>
        <el-tooltip v-if="store.user" content="数据看板"><el-button class="dashboard-toggle" :icon="DataBoard" :type="dashboard ? 'primary' : 'default'" circle :aria-pressed="dashboard" aria-label="数据看板" @click="dashboard = !dashboard"/></el-tooltip>
        <el-tooltip v-if="store.user" content="刷新（F5）"><el-button :icon="Refresh" :loading="store.busy" :disabled="mutating || !activeRepository" circle aria-label="刷新" aria-keyshortcuts="F5" @click="refresh"/></el-tooltip>
        <FocusWidget/>
        <ThemeSwitch/>
        <!-- The last button anchors the tooltip inward. Viewport-based shifting misplaces it under CSS zoom. -->
        <el-tooltip content="设置" placement="bottom-end" :teleported="false" :popper-options="{ modifiers: [{ name: 'preventOverflow', enabled: false }] }">
          <el-button :icon="Setting" circle :disabled="pending" aria-label="连接设置" @click="openSettings"/>
        </el-tooltip>
      </div>
    </header>

    <main v-if="!detached && !store.user" class="welcome" v-loading="booting">
      <div class="welcome-copy"><span class="eyebrow">从项目到每一项工作</span><h1>让团队工作<br/>清晰、有序。</h1><p>将 Gitea 仓库里的项目、里程碑和工作内容<br/>整合到一个专注的桌面工作空间。</p><el-button type="primary" size="large" :icon="Connection" @click="settings = true">连接 Gitea 仓库</el-button><small>项目视图 · 工作协作 · 进度跟踪</small></div>
      <div class="welcome-preview"><div class="preview-top"><span class="preview-dot"></span>工作空间 <span class="preview-badge">三级视图</span></div><div class="preview-project"><el-icon><Folder/></el-icon>项目</div><div class="preview-milestone"><el-icon><Flag/></el-icon>里程碑</div><div class="preview-task"><span class="task-dot"></span>梳理需求与实施计划 <span>进行中</span></div><div class="preview-task"><span class="task-dot"></span>协作推进与交付验收 <span>进行中</span></div><div class="preview-bottom"><el-icon><CircleCheck/></el-icon> 每一项工作，都有清晰的归属</div></div>
    </main>

    <main v-else class="workspace">
      <el-alert v-if="store.filterWarning" :title="store.filterWarning" type="warning" :closable="false"/>
      <el-alert v-if="store.stale" title="刷新失败，当前显示上次完整数据。请检查网络后重试。" type="warning" :closable="false"/>
      <el-alert v-if="searchLoading" title="正在搜索评论和附件文件名…" type="info" :closable="false"/>
      <el-alert v-else-if="searchIncomplete" title="部分评论或附件文件名加载失败，搜索结果可能不完整。请刷新重试。" type="warning" :closable="false"/>
      <el-alert v-if="store.changeWarning" :title="store.changeWarning" type="warning" :closable="false"/>
      <el-alert v-if="store.detailSnapshot?.repository.archived" title="仓库已归档，当前为只读模式。" type="info" :closable="false"/>
      <WorkDashboard v-if="dashboard" :tree="tree" :today="today" :projects="projects" v-model:project-keys="projectKeys" :pending="pending" @select="selectDashboardNode" @back="dashboard = false"/>
      <section v-show="!dashboard" ref="panels" class="workspace-panels" :style="detached ? undefined : panelResize.panelStyle.value" :class="{ resizable: !detached, 'detached-panel': detached, 'is-resizing': panelResize.dragging.value }">
        <WorkTree v-if="!detached" ref="workTree" :active="!dashboard" :tree="directoryTree" :current-issue="currentIssue" :today="today" :projects="projects" v-model:project-keys="projectKeys" :pending="pending" :prepare-edit="leaveInlineEdit" @busy="mutating = $event"
          @select="selectNode" @create="treeCreate" @change-state="treeChangeState" @copy-link="treeCopyLink" @open-tab="treeOpenTab" @manage="manager = true"/>
        <div v-if="!detached" class="workspace-divider" role="separator" tabindex="0" aria-label="调整工作目录宽度" aria-orientation="vertical"
          :aria-valuemin="Math.round(panelResize.minimum.value)" :aria-valuemax="Math.round(panelResize.maximum.value)" :aria-valuenow="panelResize.width.value" :aria-valuetext="`${panelResize.width.value} 像素`"
          title="拖动调整目录宽度，双击恢复默认" @pointerdown="panelResize.pointerDown" @pointermove="panelResize.pointerMove" @pointerup="panelResize.pointerUp" @pointercancel="panelResize.pointerCancel" @lostpointercapture="panelResize.finish()" @dblclick="panelResize.reset" @keydown="panelResize.keydown"/>
        <section class="detail-panel" v-loading="store.detailLoading || (detached && booting)">
          <div v-if="tabs.length > 1" class="detail-tabs" role="tablist" aria-label="工作内容标签" @dragend="endTabDrag">
            <el-dropdown v-for="(item, index) in tabs" :key="item.key" class="detail-tab" :class="{ selected: item === active, dragging: item === draggedTab,
              'drop-before': item === dropTarget && index < draggedTabIndex, 'drop-after': item === dropTarget && index > draggedTabIndex }"
              trigger="contextmenu" :trigger-keys="[]" :tabindex="-1" :persistent="false" :disabled="pending" placement="bottom-start" @command="tabCommand($event, item)">
              <div class="tab-controls" @dragover="dragOverTab($event, item)" @dragleave="dropTarget === item && (dropTarget = undefined)" @drop="dropTab($event, item)">
              <button role="tab" :aria-selected="item === active" :disabled="pending" :title="item.target ? item.target.repo + ' · ' + tabTitle(item) : tabTitle(item)"
                :draggable="item !== fixed && !pending" @dragstart="startTabDrag($event, item)" @click="switchTab(item)">
                <template v-if="item === fixed"><el-icon class="preview-icon" aria-hidden="true"><Document/></el-icon>预览</template>
                <template v-else><el-icon v-if="item.pinned" class="preview-icon" aria-label="已固定"><PushpinIcon/></el-icon>{{ tabTitle(item) }}</template>
              </button>
              <button v-if="item !== fixed && !item.pinned" class="tab-close" :disabled="pending" :aria-label="'关闭标签 ' + tabTitle(item)" @click="closeTab(item)">×</button>
              </div>
              <template #dropdown>
                <el-dropdown-menu aria-label="标签页操作">
                  <el-dropdown-item v-if="item !== fixed && !item.attachment" command="pin">{{ item.pinned ? '取消固定' : '固定' }}</el-dropdown-item>
                  <el-dropdown-item command="close-all" :disabled="!tabs.some(tab => tab !== fixed && !tab.pinned)">关闭所有标签页</el-dropdown-item>
                </el-dropdown-menu>
              </template>
            </el-dropdown>
          </div>
          <div v-if="detached" class="detached-toolbar"><strong>{{ detached.context.repo }} · #{{ detached.number }}</strong><el-button text :icon="Refresh" :disabled="pending || expired" @click="refresh">刷新</el-button></div>
          <AttachmentPreview v-for="item in attachmentTabs" v-show="active.key === item.key" :key="item.key" :file="item.file" :active="active.key === item.key"/>
          <template v-if="store.issue && !active.attachment">
            <div class="detail-breadcrumb">
              <template v-if="Object.keys(store.workspaces).length > 1">{{ store.detailContext?.repo }}<el-icon><ArrowRight/></el-icon></template>{{ projectName }}<el-icon><ArrowRight/></el-icon>{{ store.issue.milestone?.title || '未分配里程碑' }}<el-icon><ArrowRight/></el-icon>#{{ store.issue.number }}
              <div class="detail-link-actions">
                <el-button v-if="!detached && active === fixed" text :icon="PushpinIcon" class="external-button" :disabled="pending" @click="pinPreview">固定到新标签页</el-button>
                <el-button text :icon="CopyDocument" class="external-button" @click="copyDetailMcpReference">复制MCP信息</el-button>
                <el-button text :icon="CopyDocument" class="external-button" @click="copyIssueLink">复制链接地址</el-button>
                <el-button text :icon="Link" class="external-button" @click="openExternal">Gitea中打开</el-button>
              </div>
            </div>
            <div ref="scrollArea" class="detail-scroll">
              <el-alert v-if="!detached && !selectedVisible" class="filtered-issue-notice" title="此工作内容不符合当前筛选条件，已从左侧目录隐藏。" type="info" :closable="false"/>
              <div class="issue-title-row"><el-tag :type="store.issue.state === 'open' ? 'success' : 'info'" effect="light">{{ store.issue.state === 'open' ? '未关闭' : '已关闭' }}</el-tag><span class="issue-id">工作内容 #{{ store.issue.number }}</span></div>
              <div class="issue-heading">
                <div class="editable-heading" :class="{ concealed: inlineField === 'title' }">
                  <h2>{{ store.issue.title }}</h2><button v-if="store.canEditDetail" type="button" class="field-edit" aria-label="编辑标题" title="编辑标题" :disabled="pending" @click="editIssue('title')"><el-icon><Edit/></el-icon></button>
                </div>
                <div v-if="inlineField === 'title'" id="issue-edit-title"></div>
              </div>
              <div class="issue-byline"><span>{{ store.issue.user.full_name || store.issue.user.login }} 创建于 {{ date(store.issue.created_at) }}</span><el-button size="small" :type="store.issue.state === 'open' ? 'danger' : 'success'" plain :icon="store.issue.state === 'open' ? CircleClose : Refresh" :disabled="pending || !store.canEditDetail" @click="changeState()">{{ store.issue.state === 'open' ? '关闭' : '重新打开' }}</el-button></div>
              <IssueMetadata :key="JSON.stringify([store.detailContext?.generation, store.detailContext?.repo, store.issue.number])" :issue="store.issue" :project-name="projectName" :disabled="pending || !!inlineField || !store.canEditDetail" @busy="mutating = $event"/>
              <div v-if="inlineField === 'body'" id="issue-edit-body"></div>
              <template v-else>
                <div class="section-label editable-heading"><span>工作说明</span><button v-if="store.canEditDetail" type="button" class="field-edit" aria-label="编辑工作说明" title="编辑工作说明" :disabled="pending" @click="editIssue('body')"><el-icon><Edit/></el-icon></button></div>
                <MarkdownBody v-if="store.issue.body || store.issue.assets?.length" :text="store.issue.body || ''" :attachments="store.issue.assets" attachment-label="正文附件" :base-url="store.issue.html_url" :issue-number="store.issue.number"/><p v-else class="empty-description">暂无工作说明</p>
              </template>
              <div class="comments-heading"><strong>讨论与进展 <span>{{ store.comments.length }} 条讨论 · {{ store.changes.length }} 条变更</span></strong><span>更新于 {{ date(store.issue.updated_at) }}</span></div>
              <IssueTimeline :key="JSON.stringify([store.detailContext?.generation, store.detailContext?.repo, store.issue.number])" :issue="store.issue" :comments="store.comments" :changes="store.changes" :projects="store.detailSnapshot?.projects || []" :warning="store.timelineWarning" :comment-access="store.canEditDetail ? store.detailSnapshot?.commentAccess : undefined" :disabled="pending || !!inlineField" @dirty="commentEditDirty = $event" @editing="finishCommentEdit = $event" @busy="mutating = $event"/>
              <div class="comment-editor"><MarkdownEditor :key="JSON.stringify([store.detailContext?.generation, store.detailContext?.repo, store.issue.number])" ref="commentInput" v-model="commentDraft" :base-url="store.issue.html_url" :issue-number="store.issue.number" label="评论" placeholder="记录进展、提出问题或补充说明…" :disabled="pending || !store.canEditDetail" @files="commentFiles.add"/><div><div class="attachment-toolbar"><AttachmentButton :disabled="pending || !store.canEditDetail || !commentInput?.ready" :loading="commentFiles.reading.value" @files="commentFiles.add"/><span>{{ commentFiles.reading.value ? '正在读取附件…' : '可粘贴或拖入附件，发表评论时上传' }}</span></div><el-button size="small" type="primary" :icon="ChatDotRound" :loading="mutating" :disabled="pending || !store.canEditDetail || !commentDraft.trim()" @click="postComment()">评论</el-button></div></div>
            </div>
          </template>
          <el-alert v-else-if="active.error" :title="active.error" type="error" :closable="false"><el-button text @click="show(active, true)">重试</el-button></el-alert>
          <el-alert v-else-if="detached && windowError" :title="windowError" type="error" :closable="false"/>
          <div v-else-if="!detached && !active.target && !active.attachment" class="detail-placeholder"><div class="placeholder-icon"><Document/></div><h2>{{ selectedNode ? selectedNode.label : '从左侧选择一项工作' }}</h2><p>{{ selectedNode ? `当前分组包含 ${selectedNode.count} 项工作内容，展开目录查看详情。` : '按项目和里程碑浏览，在这里查看详情、更新进展。' }}</p><el-button v-if="selectedNode" type="primary" plain :disabled="pending || !store.canWrite" :icon="Plus" @click="newIssue">在此分组新建工作内容</el-button><div class="placeholder-path"><span>项目</span><el-icon><ArrowRight/></el-icon><span>里程碑</span><el-icon><ArrowRight/></el-icon><span>工作内容</span></div></div>
        </section>
      </section>
    </main>
    <ConnectionDialog v-model="settings" :logout-disabled="pending || loggingOut" @logout="logout" @connected="afterConnect" @dirty="settingsDirty = $event"/>
    <IssueEditor ref="issueEditor" v-model="editor" :today="today" :original="editOriginal" :field="editField" :project-id="creationTarget.projectId" :milestone-id="creationTarget.milestoneId" @saved="afterSave" @dirty="editorDirty = $event" @busy="mutating = $event"/>
    <GroupManager v-model="manager" @dirty="managerDirty = $event" @busy="mutating = $event"/>
  </div>
</template>

<style scoped>
.search-input :deep(.el-input__prefix-inner) { gap: 4px; }
.search-mode-button { display: grid; place-items: center; width: 24px; height: 24px; padding: 0; border: 0; border-radius: 4px; background: var(--search-mode-bg, var(--tf-accent-soft)); color: var(--tf-link); font-size: 13px; font-weight: 600; cursor: pointer; }
:global(html[data-theme="light"] .search-mode-button) { --search-mode-bg: #e1ebff; }
.search-mode-button:is(:hover, :focus-visible, [aria-expanded="true"]) { background: #3668db; color: white; }
.search-mode-heading { padding: 8px 10px 0; font-size: 12px; color: var(--tf-muted); }
:global(.search-match-menu .el-dropdown-menu__item) { padding-inline: 10px; }
.search-mode-row { display: grid; grid-template-columns: 1fr 1em; align-items: center; gap: 8px; width: 100%; }
.search-mode-row .search-mode-check { margin: 0; color: var(--el-color-primary); }
.detail-tabs { display: flex; flex-wrap: wrap; flex-shrink: 0; position: relative; z-index: 2; border-bottom: 1px solid var(--tf-divider); background: var(--tf-surface-soft); }
.detail-tab { display: flex; flex: none; max-width: min(210px, 100%); min-width: 0; align-items: center; border-right: 1px solid var(--tf-divider); border-bottom: 2px solid transparent; }
.detail-tab.selected { border-bottom-color: var(--el-color-primary); background: var(--tf-surface); }
.detail-tab.dragging { opacity: .65; }
.detail-tab.drop-before { box-shadow: inset 3px 0 var(--el-color-primary); }
.detail-tab.drop-after { box-shadow: inset -3px 0 var(--el-color-primary); }
.detail-tab [draggable=true] { cursor: grab; user-select: none; }
.detail-tab [draggable=true]:active { cursor: grabbing; }
.tab-controls { display: flex; align-items: center; min-width: 0; max-width: 100%; }
.detail-tab button { color: var(--tf-muted); background: transparent; border: 0; cursor: pointer; font-size: 12px; }
.detail-tab [role=tab] { padding: 8px 10px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
html:not(.dark) .detail-tab [role=tab][aria-selected=false] { color: var(--tf-secondary); }
.detail-tab .preview-icon { margin-right: 5px; vertical-align: -2px; }
.detail-tab.selected button { color: var(--tf-text); }
.detail-tab .tab-close { padding: 4px 6px; margin-right: 3px; }
.detail-tab button:hover { background: var(--tf-hover); }
.detail-panel:has(.detail-tabs) > :deep(.el-loading-mask) { z-index: 1; }
.detail-panel { container-type: inline-size }
.editable-heading { display: flex; align-items: center; gap: 5px; }
.section-label.editable-heading { line-height: 24px; }
.section-label .field-edit { padding: 0; font-size: inherit; }
.issue-heading { display: grid; grid-template-columns: minmax(0, 1fr); align-items: center; min-height: 36px; }
.issue-heading > * { grid-area: 1 / 1; min-width: 0; }
.issue-heading .concealed { visibility: hidden; }
.editable-heading h2 { min-width: 0; }
.field-edit { flex: none; display: inline-grid; place-items: center; width: 24px; height: 24px; border: 0; border-radius: 4px; background: transparent; color: var(--tf-muted); cursor: pointer; }
.field-edit:not(:disabled):is(:hover, :focus-visible) { background: var(--tf-selected); color: var(--tf-link); }
html.dark .detail-link-actions .external-button:not(:disabled):is(:hover, :active, :focus-visible) {
  background-color: #2b3646;
  color: #fff;
}
.workspace-panels.detached-panel { grid-template-columns: minmax(0, 1fr); }
.detached-toolbar { display: flex; align-items: center; justify-content: space-between; padding: 4px 12px; border-bottom: 1px solid var(--tf-divider); }
.dashboard-mode > .workspace { overflow: auto; overscroll-behavior: contain; }
.dashboard-mode > .workspace > .work-dashboard { flex-shrink: 0; }
.filter-label { padding: 0 3px; border-radius: 3px; }
</style>


