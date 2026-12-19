<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ElMessage, ElTree, ElTreeV2, type TreeInstance, type TreeV2Instance } from 'element-plus'
import { webZoomFactor } from '../zoom'
import { Check, Finished, Folder, Flag, Plus, SetUp, User as UserIcon } from '@element-plus/icons-vue'
import type { IssueChange, TreeNode } from '../../../shared/types'
import type { ProjectOption } from '../../../shared/tree'
import { dashboardGroups, uniqueIssueNodes } from '../../../shared/tree'
import { milestoneTiming } from '../../../shared/milestones'
import { localDay } from '../../../shared/dates'
import IssueDeadline from './IssueDeadline.vue'
import BatchIssueActions from './BatchIssueActions.vue'
import { useWorkspace } from '../store'
import { useTreeMove } from '../useTreeMove'
import TreeIssueLabels from './TreeIssueLabels.vue'
import { textSearchKeys, matchesText } from '../textSearch'

const props = defineProps<{ tree: TreeNode[]; currentIssue?: { repo: string; number: number }; today: Date; projects: ProjectOption[]; projectKeys: string[]; pending: boolean; active?: boolean; prepareEdit: () => Promise<boolean> }>()
const emit = defineEmits<{
  'update:projectKeys': [value: string[]]
  select: [node: TreeNode]
  create: [node?: TreeNode]
  changeState: [node: TreeNode]
  copyLink: [node: TreeNode]
  openTab: [node: TreeNode]
  manage: []
  busy: [boolean]
}>()
const store = useWorkspace()
const multi = ref(false), checked = ref(new Set<string>())
const issueKey = (node: TreeNode) => `${node.repo || store.context?.repo}#${node.issueNumber}`
const selectable = computed(() => {
  const groups = new Map<string, TreeNode[]>()
  function visit(node: TreeNode): TreeNode[] {
    if (node.kind === 'issue') {
      return store.workspaces[node.repo || store.context?.repo || '']?.snapshot.repository.archived === false ? [node] : []
    }
    const issues = (node.children || []).flatMap(visit)
    groups.set(node.key, issues)
    return issues
  }
  const issues = multi.value ? uniqueIssueNodes(props.tree.flatMap(visit)) : []
  return { groups, issues }
})
const selected = computed(() => selectable.value.issues.filter(node => checked.value.has(issueKey(node))))
watch(selected, nodes => {
  if (nodes.length !== checked.value.size) checked.value = new Set(nodes.map(issueKey))
})
function setMulti(value: boolean) {
  checked.value.clear()
  multi.value = value
  closeMenu()
}
function members(node: TreeNode) {
  if (node.kind !== 'issue') return selectable.value.groups.get(node.key) || []
  return store.workspaces[node.repo || store.context?.repo || '']?.snapshot.repository.archived === false ? [node] : []
}
function toggleNode(node: TreeNode) {
  if (props.pending) return
  const keys = members(node).map(issueKey)
  const remove = keys.every(key => checked.value.has(key))
  for (const key of keys) {
    if (remove) checked.value.delete(key)
    else checked.value.add(key)
  }
}
function checkState(node: TreeNode) {
  const issues = members(node)
  const count = issues.reduce((total, item) => total + Number(checked.value.has(issueKey(item))), 0)
  return { checked: !!count && count === issues.length, indeterminate: !!count && count < issues.length, disabled: props.pending || !issues.length }
}
watch(() => store.context?.generation, () => setMulti(false))
function change(node: TreeNode): IssueChange | undefined {
  return node.state === 'open' && node.issueId !== undefined ? store.localChanges[node.repo || store.context?.repo || '']?.items[node.issueId] : undefined
}
function changeTitle(node: TreeNode): string {
  const value = change(node)
  return [value?.kind === 'new' ? '新增工作内容' : '', value?.body ? '正文已修改' : '', value?.comments ? '评论数增加' : ''].filter(Boolean).join('；')
}
const todayDate = computed(() => localDay(props.today))
const treeRef = ref<TreeInstance | TreeV2Instance>()
const virtualTree = () => treeRef.value as TreeV2Instance | undefined
const regularTree = () => treeRef.value as TreeInstance | undefined
const treeHeight = ref(600)
const currentKey = ref<string>()
let resizeObserver: ResizeObserver | undefined
const treeScroll = ref<HTMLElement>()
let locateHighlight: Animation | undefined
async function waitForExpansion(): Promise<void> {
  // ElTree defers the expanded state, then changes max-height in the next frame.
  await nextTick()
  do {
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
  } while (treeScroll.value?.querySelector('.el-collapse-transition-enter-active'))
}
function highlightRow(row: HTMLElement): void {
  const content = row.querySelector('.el-tree-node__content')
  if (!content) return
  locateHighlight?.cancel()
  const highlight = { boxShadow: 'inset 0 0 0 2px var(--el-color-primary), inset 0 0 0 50px rgb(64 158 255 / 24%)' }
  const reducedMotion = document.documentElement.classList.contains('reduced-motion')
  locateHighlight = content.animate(reducedMotion ? [highlight, highlight] : [
    highlight, { ...highlight, offset: 0.3 }, { boxShadow: getComputedStyle(content).boxShadow }
  ], { id: 'locate-current-issue', duration: 1400, easing: 'ease-out' })
}
async function revealIssue(number: number, repo = store.context?.repo, highlight = false): Promise<TreeNode | undefined> {
  const previousFocus = document.activeElement
  await nextTick()
  const repository = props.tree.find(node => node.kind === 'repository' && node.repo === repo)
  const projects = repository?.children ?? (repo === store.context?.repo ? props.tree : [])
  for (const project of projects) for (const milestone of project.children || []) {
    const issue = milestone.children?.find(node => node.issueNumber === number)
    if (!issue) continue
    for (const branch of [...(repository ? [repository] : []), project, milestone]) expandBranch(branch.key)
    currentKey.value = issue.key
    treeRef.value?.setCurrentKey(issue.key)
    await nextTick()
    if (virtualized.value) {
      virtualTree()?.scrollToNode(issue.key, highlight ? 'center' : 'auto')
      await nextTick()
    } else await waitForExpansion()
    const row = treeScroll.value?.querySelector<HTMLElement>(`[data-key="${CSS.escape(issue.key)}"]`)
    if (!row || currentKey.value !== issue.key || (highlight && (props.currentIssue?.repo !== repo || props.currentIssue?.number !== number))) return issue
    if (!virtualized.value) row.scrollIntoView({ block: highlight ? 'center' : 'nearest', inline: 'nearest' })
    if (document.activeElement === previousFocus) row.focus({ preventScroll: true })
    if (highlight) highlightRow(row)
    return issue
  }
}
async function locateCurrentIssue(): Promise<void> {
  const target = props.currentIssue
  if (target && !await revealIssue(target.number, target.repo, true)) {
    ElMessage.info('当前工作不在目录中，请检查筛选条件。')
  }
}
defineExpose({ revealIssue })
const count = computed(() => dashboardGroups(props.tree).issues.length)
const projectQuery = ref('')
const projectFilter = ref<HTMLElement>()
const projectSelectionWidth = ref(0), projectFilterFocused = ref(false), visibleProjects = ref(1)
let projectResizeObserver: ResizeObserver | undefined
let projectResizeFrame = 0
const projectIndex = computed(() => props.projects.map(project => ({ project, keys: textSearchKeys(project.title) })))
// Let the select lay out the actual labels, including the search input and overflow counter.
watch([() => props.projectKeys, projectIndex, projectSelectionWidth, projectFilterFocused, projectQuery], async (_, __, onCleanup) => {
  let current = true
  onCleanup(() => { current = false })
  visibleProjects.value = Math.max(1, props.projectKeys.length)
  while (visibleProjects.value > 1) {
    await nextTick()
    if (!current) return
    const items = projectFilter.value?.querySelectorAll<HTMLElement>('.el-select__selection > .el-select__selected-item:not(.is-hidden, .el-select__placeholder)')
    if (!items?.length || !items[0].offsetHeight) return
    const firstRowBottom = items[0].offsetTop + items[0].offsetHeight
    const wrapped = Array.from(items).findIndex(item => item.offsetTop >= firstRowBottom)
    if (wrapped < 0) return
    visibleProjects.value = Math.max(1, Math.min(wrapped, visibleProjects.value - 1))
  }
}, { flush: 'post', immediate: true })
function filterProjectOptions(query: string): void { projectQuery.value = query }
function projectChanged(value: unknown): void {
  emit('update:projectKeys', Array.isArray(value) ? value.filter((key): key is string => typeof key === 'string') : [])
}
const expanded = new Map<string, boolean>()
let expandNewNodes = true
const branches = computed(() => props.tree.flatMap(node => node.kind === 'repository' ? [node, ...(node.children || []).flatMap(project => [project, ...(project.children || [])])] : [node, ...(node.children || [])]))
const virtualized = computed(() => Object.values(store.workspaces).reduce((sum, { snapshot }) =>
  sum + snapshot.issues.length, store.filters.showEmptyGroups ? branches.value.length : 0) > 300)
const expandedKeys = computed(() => branches.value.filter(branch => expanded.get(branch.key) ?? expandNewNodes).map(branch => branch.key))
function expandBranch(key: string) {
  expanded.set(key, true)
  if (virtualized.value) {
    const node = virtualTree()?.getNode(key)
    if (node && !node.expanded) virtualTree()?.expandNode(node)
  } else {
    const node = regularTree()?.getNode(key)
    if (node && !node.expanded) node.expand(undefined, false)
  }
}
const { draggable, dropHint, start, over, leave, drop, cancel } = useTreeMove({
  disabled: () => props.pending || props.active === false || multi.value,
  prepare: props.prepareEdit,
  busy: value => emit('busy', value),
  getNode: key => treeRef.value?.getNode(key)?.data as TreeNode | undefined,
  getParent: key => treeRef.value?.getNode(key)?.parent?.data as TreeNode | undefined,
  expand: expandBranch,
  async moved(source, target, issue) {
    await nextTick()
    const repo = target.repo || store.context?.repo
    const project = branches.value.find(node => node.kind === 'project' && node.projectId === target.projectId && (node.repo || store.context?.repo) === repo)
    const group = project?.children?.find(node => node.milestoneId === (issue.milestone?.id || 0))
    const row = group?.children?.find(node => node.issueId === issue.id)
    if (currentKey.value === source.key) currentKey.value = row?.key
    if (!project || !group || !row) return
    expandBranch(project.key)
    expandBranch(group.key)
    if (currentKey.value === row.key) treeRef.value?.setCurrentKey(row.key)
  }
})
watch(() => props.tree, cancel)
function restoreExpansion(): void {
  if (virtualized.value) {
    virtualTree()?.setExpandedKeys(branches.value.filter(branch => expanded.get(branch.key) ?? expandNewNodes).map(branch => branch.key))
    return
  }
  for (const branch of branches.value) {
    const node = regularTree()?.getNode(branch.key)
    const shouldExpand = expanded.get(branch.key) ?? expandNewNodes
    if (shouldExpand && !node?.expanded) node?.expand(undefined, false)
    else if (!shouldExpand && node?.expanded) node.collapse()
  }
}
function expandAll(value: boolean): void {
  expandNewNodes = value
  expanded.clear()
  restoreExpansion()
}
watch(() => props.tree, async () => { await nextTick(); if (!virtualized.value) restoreExpansion() }, { flush: 'post' })
async function focusTree(event: FocusEvent): Promise<void> {
  if (!virtualized.value || event.target !== treeScroll.value) return
  const key = currentKey.value && virtualTree()?.getNode(currentKey.value) ? currentKey.value : props.tree[0]?.key
  if (!key) return
  virtualTree()?.scrollToNode(key)
  await nextTick()
  treeScroll.value?.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`)?.focus({ preventScroll: true })
}
function selectNode(node: TreeNode): void {
  if (multi.value) { toggleNode(node); return }
  currentKey.value = node.key
  emit('select', node)
}
async function treeKeydown(event: KeyboardEvent): Promise<void> {
  if (!virtualized.value || !['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'Enter', ' '].includes(event.key)) return
  const element = (event.target as HTMLElement).closest<HTMLElement>('[role="treeitem"]')
  const node = element?.dataset.key ? virtualTree()?.getNode(element.dataset.key) : undefined
  if (!node) return
  event.preventDefault()
  if (event.key === 'Enter' || event.key === ' ') { selectNode(node.data as TreeNode); return }
  let key = node.key
  if (event.key === 'ArrowRight' && !node.isLeaf) {
    if (!node.expanded) virtualTree()?.expandNode(node)
    else key = node.children?.[0]?.key || key
  } else if (event.key === 'ArrowLeft') {
    if (node.expanded) virtualTree()?.collapseNode(node)
    else key = node.parent?.key || key
  } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
    const visible: string[] = []
    const visit = (nodes: TreeNode[]) => { for (const item of nodes) { visible.push(item.key); if (virtualTree()?.getNode(item.key)?.expanded) visit(item.children || []) } }
    visit(props.tree)
    const index = visible.indexOf(String(key))
    key = visible[event.key === 'Home' ? 0 : event.key === 'End' ? visible.length - 1 : Math.max(0, Math.min(visible.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)))]
  }
  virtualTree()?.scrollToNode(key)
  await nextTick()
  treeScroll.value?.querySelector<HTMLElement>(`[data-key="${CSS.escape(String(key))}"]`)?.focus({ preventScroll: true })
}
watch(() => store.context, () => { expanded.clear(); expandNewNodes = true; closeMenu() })
watch(() => props.active, active => { if (active === false) closeMenu() })
function assignees(node: TreeNode): string { return node.assignees?.map(u => u.full_name || u.login).join('、') || '未指派' }

const menu = ref<{ node: TreeNode; x: number; y: number }>()
const menuRef = ref<HTMLElement>()
let menuTrigger: HTMLElement | null = null
function closeMenu(): void { menu.value = undefined }
const menuRepo = computed(() => menu.value?.node.repo || store.context?.repo || '')
const menuShowsClosed = computed(() => {
  const node = menu.value?.node
  return !!node && !!store.closedMilestones[menuRepo.value]?.[node.projectId]?.includes(node.milestoneId || 0)
})
async function toggleClosed(): Promise<void> {
  const node = menu.value?.node, repo = menuRepo.value
  closeMenu()
  if (node?.kind !== 'milestone' || props.pending) return
  try { await store.toggleClosedMilestone(repo, node.projectId, node.milestoneId || 0) }
  catch (error) { ElMessage.error((error as Error).message) }
}
function resetOrder() {
  const node = menu.value?.node
  closeMenu()
  if (node?.kind !== 'milestone' || props.pending) return
  try { store.setIssueOrder(node) }
  catch (error) { ElMessage.warning((error as Error).message) }
}
async function openMenu(event: MouseEvent, node: TreeNode): Promise<void> {
  closeMenu()
  if (node.kind === 'repository') return
  event.preventDefault()
  menuTrigger = (event.target as HTMLElement).closest<HTMLElement>('[role="treeitem"]')
  const scale = webZoomFactor()
  menu.value = { node, x: Math.max(4, Math.min(event.clientX / scale, window.innerWidth / scale - 188)), y: Math.max(4, Math.min(event.clientY / scale, window.innerHeight / scale - 48)) }
  await nextTick()
  if (!menu.value || !menuRef.value) return
  menu.value.x = Math.max(4, Math.min(menu.value.x, window.innerWidth / scale - menuRef.value.offsetWidth - 4))
  menu.value.y = Math.max(4, Math.min(menu.value.y, window.innerHeight / scale - menuRef.value.offsetHeight - 4))
  menuRef.value?.focus({ preventScroll: true })
}
function issueMenuAction(action: 'copy' | 'open'): void {
  const node = menu.value?.node
  closeMenu()
  if (node?.kind !== 'issue') return
  if (action === 'open') emit('openTab', node)
  else emit('copyLink', node)
}
async function copyMcpReference(): Promise<void> {
  const node = menu.value?.node
  closeMenu()
  if (!node) return
  const repo = node.repo || store.context?.repo
  const projects = props.tree.find(root => root.kind === 'repository' && root.repo === repo)?.children || props.tree
  const project = projects.find(item => item.kind === 'project' && item.projectId === node.projectId)
  const milestone = project?.children?.find(item => item.milestoneId === node.milestoneId)
  if (!repo || !project || (node.kind !== 'project' && !milestone)) {
    ElMessage.error('目录已更新，请重新选择要复制的项目。')
    return
  }
  try {
    const result = await window.taskflow.copyMcpReference({
      repo, project: { id: project.projectId, title: project.label },
      milestone: milestone && { id: milestone.milestoneId!, title: milestone.label },
      issue: node.kind === 'issue' ? { number: node.issueNumber!, title: node.label } : undefined
    })
    if (result.ok) ElMessage.success('MCP 信息已复制')
    else ElMessage.error(result.error.message)
  } catch { ElMessage.error('复制 MCP 信息失败，请重试。') }
}
function focusMenuItem(direction: number): void {
  const items = [...(menuRef.value?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') || [])]
  if (!items.length) return
  const index = items.indexOf(document.activeElement as HTMLButtonElement)
  items[index < 0 ? direction > 0 ? 0 : items.length - 1 : (index + direction + items.length) % items.length]?.focus()
}
function runMenu(): void {
  const node = menu.value?.node
  closeMenu()
  if (!node || props.pending || !store.canWrite) return
  if (node.kind === 'milestone') emit('create', node)
  else emit('changeState', node)
}
function outside(event: Event): void { if (!menuRef.value?.contains(event.target as Node)) closeMenu() }
function scroll(event: Event): void {
  if (event.target === document || event.target === window || (event.target instanceof Element && treeScroll.value?.contains(event.target))) closeMenu()
}
function keydown(event: KeyboardEvent): void {
  if (event.key === 'Escape' && menu.value) { event.preventDefault(); closeMenu(); menuTrigger?.focus() }
}
watch(() => props.tree, closeMenu)
onMounted(() => {
  const selection = projectFilter.value?.querySelector('.el-select__selection')
  projectResizeObserver = new ResizeObserver(([entry]) => {
    cancelAnimationFrame(projectResizeFrame)
    projectResizeFrame = requestAnimationFrame(() => { projectSelectionWidth.value = entry.contentRect.width })
  })
  if (selection) projectResizeObserver.observe(selection)
  resizeObserver = new ResizeObserver(entries => { treeHeight.value = Math.max(42, Math.floor(entries[0].contentRect.height)) })
  if (treeScroll.value) resizeObserver.observe(treeScroll.value)
  document.addEventListener('pointerdown', outside)
  document.addEventListener('keydown', keydown)
  window.addEventListener('resize', closeMenu)
  window.addEventListener('scroll', scroll, true)
})
onBeforeUnmount(() => {
  locateHighlight?.cancel()
  projectResizeObserver?.disconnect()
  cancelAnimationFrame(projectResizeFrame)
  resizeObserver?.disconnect()
  document.removeEventListener('pointerdown', outside)
  document.removeEventListener('keydown', keydown)
  window.removeEventListener('resize', closeMenu)
  window.removeEventListener('scroll', scroll, true)
})
</script>

<template>
  <aside class="tree-panel" v-loading="store.busy">
    <div class="panel-heading">
      <div class="tree-heading-summary" :class="{ multi }">
        <strong>工作目录</strong>
        <BatchIssueActions v-if="multi" :nodes="selected" :pending="pending" :prepare="prepareEdit"
          @busy="emit('busy', $event)" @failed="nodes => checked = new Set(nodes.map(issueKey))"/>
        <span v-else>{{ count }} 项<small>工作内容</small></span>
      </div>
      <div class="tree-actions">
        <el-tooltip placement="top" :enterable="false" :hide-after="0" :content="store.filters.showEmptyGroups ? '隐藏空项目和空里程碑' : '显示空项目和空里程碑'" :disabled="active === false">
          <el-button circle size="small" :type="store.filters.showEmptyGroups ? 'primary' : undefined"
            :aria-pressed="store.filters.showEmptyGroups" aria-label="显示空项目和空里程碑" :disabled="pending || !store.snapshot"
            @click="store.filters.showEmptyGroups = !store.filters.showEmptyGroups">
            <template #icon>
              <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M1.5 5V4a1.5 1.5 0 0 1 1.5-1.5h3l2 2h1.5 M12.5 4.5H13A1.5 1.5 0 0 1 14.5 6v1 M14.5 10v2a1.5 1.5 0 0 1-1.5 1.5h-1 M9 13.5H7 M4 13.5H3A1.5 1.5 0 0 1 1.5 12 M1.5 9.5V8"/>
              </svg>
            </template>
          </el-button>
        </el-tooltip>
        <el-tooltip :content="multi ? '关闭多选模式' : '开启多选模式'" :disabled="active === false">
          <el-button circle size="small" :icon="Finished" :type="multi ? 'primary' : undefined" :aria-pressed="multi" aria-label="多选模式" :disabled="pending || !store.snapshot" @click="setMulti(!multi)"/>
        </el-tooltip>
        <el-tooltip content="一键折叠" :disabled="active === false"><el-button circle size="small" aria-label="一键折叠" :disabled="!tree.length" @click="expandAll(false)"><template #icon><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><rect x="2" y="2" width="12" height="12" rx="2"/><path d="M5 8h6"/></svg></template></el-button></el-tooltip>
        <el-tooltip content="一键展开" :disabled="active === false"><el-button circle size="small" aria-label="一键展开" :disabled="!tree.length" @click="expandAll(true)"><template #icon><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><rect x="2" y="2" width="12" height="12" rx="2"/><path d="M5 8h6M8 5v6"/></svg></template></el-button></el-tooltip>
        <el-tooltip content="定位当前工作" :disabled="active === false" :enterable="false" :hide-after="0">
          <el-button circle size="small" aria-label="定位当前工作" :disabled="pending || !currentIssue" @click="locateCurrentIssue">
            <template #icon>
              <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true">
                <path d="M1.5 5V3a1.5 1.5 0 0 1 1.5-1.5h2 M11 1.5h2A1.5 1.5 0 0 1 14.5 3v2 M14.5 11v2a1.5 1.5 0 0 1-1.5 1.5h-2 M5 14.5H3A1.5 1.5 0 0 1 1.5 13v-2"/>
                <circle cx="8" cy="8" r="2.5"/>
              </svg>
            </template>
          </el-button>
        </el-tooltip>
        <el-tooltip content="项目配置" :disabled="active === false"><el-button :icon="SetUp" circle size="small" aria-label="项目配置" :disabled="pending || !store.snapshot" @click="emit('manage')"/></el-tooltip>
        <el-tooltip content="新建工作内容" :disabled="active === false"><el-button type="primary" :icon="Plus" circle size="small" aria-label="新建工作内容" :disabled="pending || !store.canWrite" @click="emit('create')"/></el-tooltip>
      </div>
    </div>
    <div ref="projectFilter" class="tree-project-filter" :class="{ 'filter-active': projectKeys.length > 0 }">
      <div v-if="Object.keys(store.workspaces).length > 1" class="muted" style="font-size:11px;margin-bottom:4px">当前操作仓库：{{ store.context?.repo }}</div>
      <el-select :model-value="projectKeys" multiple collapse-tags collapse-tags-tooltip :max-collapse-tags="visibleProjects" size="small" filterable clearable :filter-method="filterProjectOptions" @focus="projectFilterFocused = true" @blur="projectFilterFocused = false" @visible-change="projectQuery = ''" placeholder="全部项目" aria-label="筛选项目" @update:model-value="projectChanged">
        <el-option v-for="{ project, keys } in projectIndex" v-show="matchesText(keys, projectQuery)" :key="project.key" :label="project.title" :value="project.key"/>
      </el-select>
    </div>
    <div class="tree-scroll" :class="{ virtualized }" ref="treeScroll" :tabindex="virtualized ? 0 : undefined" aria-label="工作目录列表" @focus="focusTree" @keydown="treeKeydown"
      @dragover.capture="over" @dragleave="leave" @drop.capture="drop">
      <component :is="virtualized ? ElTreeV2 : ElTree" v-if="tree.length" ref="treeRef" :data="tree" node-key="key" :props="{ value: 'key' }" :height="treeHeight" :item-size="42" :default-expanded-keys="expandedKeys" :current-node-key="currentKey" :expand-on-click-node="false" highlight-current :indent="18"
        @node-click="selectNode" @node-contextmenu="openMenu" @node-expand="expanded.set($event.key, true)" @node-collapse="expanded.set($event.key, false)">
        <template #default="{ data }">
          <div class="tree-node" :class="[data.kind, data.kind === 'milestone' ? milestoneTiming(data.dueDate, today) : '', change(data) ? `issue-unread change-${change(data)?.kind}` : '', { closed: data.state === 'closed' },
            dropHint && dropHint.key === data.key ? 'drop-' + dropHint.position : '']" :title="data.label" :data-issue-number="data.issueNumber" :data-repo="data.repo || store.context?.repo"
            :draggable="draggable(data)" @dragstart="start($event, data)" @dragend="cancel">
            <input v-if="multi" type="checkbox" class="batch-check" :aria-label="'选择' + data.label" v-bind="checkState(data)" @click.stop @keydown.stop @change="toggleNode(data)"/>
            <el-icon v-if="(data.kind === 'project' || data.kind === 'repository')" class="folder-icon"><Folder/></el-icon>
            <el-icon v-else-if="data.kind === 'milestone'" class="milestone-icon"><Flag/></el-icon>
            <span v-else class="task-dot" :class="{ complete: data.state === 'closed' }"></span>
            <div v-if="data.kind === 'issue'" class="tree-issue-content">
              <div class="tree-issue-heading"><span class="tree-node-text"><small>#{{ data.issueNumber }}</small><span class="tree-issue-title">{{ data.label }}</span></span><span v-if="change(data)" class="issue-change-badge" :class="change(data)?.kind" :title="changeTitle(data)" :aria-label="changeTitle(data)">{{ change(data)?.kind === 'new' ? '新增' : '有变更' }}</span></div>
              <div class="tree-issue-meta">
                <IssueDeadline v-if="data.dueDate" class="tree-deadline" :day="data.dueDate" :state="data.state" :today="todayDate"/>
                <span class="tree-assignees" :title="`负责人：${assignees(data)}`"><el-icon><UserIcon/></el-icon>{{ assignees(data) }}</span>
                <TreeIssueLabels v-if="data.labels?.length" :labels="data.labels"/>
                <span v-else class="tree-no-label">无标签</span>
              </div>
            </div>
            <span v-else class="tree-node-text">{{ data.label }}</span>
            <span v-if="data.kind !== 'issue'" class="tree-count">{{ dropHint?.key === data.key ? '移到这里' : data.count }}</span>
          </div>
        </template>
      </component>
      <el-empty v-else :image-size="72" :description="store.snapshot ? '没有符合筛选的工作内容' : '选择仓库或刷新以加载数据'"/>
    </div>
    <div class="tree-footer"><span class="sync-dot" :class="{ stale: store.stale }"></span>{{ store.syncedAt ? `更新于 ${store.syncedAt}` : '等待同步' }}<span>Gitea API</span></div>
  </aside>
  <Teleport to="body">
    <div v-if="menu" ref="menuRef" class="tree-context-menu" role="menu" aria-label="目录操作" tabindex="-1" :style="{ left: `${menu.x}px`, top: `${menu.y}px` }" @keydown.down.prevent="focusMenuItem(1)" @keydown.up.prevent="focusMenuItem(-1)">
      <button v-if="menu.node.kind === 'issue'" role="menuitem" @click="issueMenuAction('copy')">复制Gitea链接地址</button>
      <button role="menuitem" @click="copyMcpReference">复制MCP信息</button>
      <button v-if="menu.node.kind === 'issue'" role="menuitem" @click="issueMenuAction('open')">新标签页打开</button>
      <button v-if="menu.node.kind !== 'project'" role="menuitem" :disabled="pending || !store.canWrite" @click="runMenu">{{ menu.node.kind === 'milestone' ? '新建工作内容' : menu.node.state === 'open' ? '关闭工作内容' : '重新打开工作内容' }}</button>
      <button v-if="menu.node.kind === 'milestone' && store.issueRanks(menu.node)" role="menuitem" :disabled="pending" @click="resetOrder">恢复默认排序</button>
      <button v-if="menu.node.kind === 'milestone'" class="closed-toggle" role="menuitemcheckbox" :aria-checked="menuShowsClosed" :disabled="pending" @click="toggleClosed">
        显示已关闭工作<el-icon v-if="menuShowsClosed" aria-hidden="true"><Check/></el-icon>
      </button>
    </div>
  </Teleport>
</template>

<style scoped>
.tree-scroll.virtualized { overflow: hidden; }
.panel-heading { container-type: inline-size; }
.tree-heading-summary { display: flex; align-items: center; white-space: nowrap; }
.tree-heading-summary small { font-size: inherit; }
@container (max-width: 350px) {
  .tree-heading-summary small, .tree-heading-summary.multi strong { display: none; }
  .tree-actions { gap: 3px; }
}
.batch-check { flex: none; margin: 0; accent-color: var(--el-color-primary); cursor: pointer; }
.tree-project-filter { padding: 0 10px 5px; }
.tree-node.milestone.this-week, .tree-node.milestone.this-week .milestone-icon { color: var(--tf-milestone-week); }
.tree-node.milestone.overdue, .tree-node.milestone.overdue .milestone-icon { color: var(--tf-milestone-overdue); }
.tree-project-filter .el-select { width: 100%; }
.tree-node { font-size: 13px; }
.tree-node.project, .tree-node.milestone { font-size: 14px; }
.tree-node.issue { font-size: 13px; }
.tree-scroll :deep(.el-tree-node__content:has(.issue[draggable=true])) { position: relative; }
.tree-node.issue[draggable=true] { cursor: grab; user-select: none; }
/* Include the row indentation in the drag area, keeping labels and their tooltips above it. */
.tree-node.issue[draggable=true]::before { content: ''; position: absolute; inset: 0; }
.tree-node.issue[draggable=true] > * { position: relative; }
.tree-node.issue[draggable=true]:active { cursor: grabbing; }
.tree-scroll :deep(.el-tree-node__content:has(.drop-inside)) { background: var(--tf-selected); box-shadow: inset 0 0 0 2px var(--el-color-primary); }
.drop-inside .tree-count { flex: none; color: white; background: var(--el-color-primary); }
.tree-node.issue:is(.drop-before, .drop-after)::after {
  content: ''; position: absolute; left: 8px; right: 6px; height: 3px; border-radius: 2px;
  background: var(--el-color-primary); pointer-events: none;
}
.tree-node.issue.drop-before::after { top: 0; }
.tree-node.issue.drop-after::after { bottom: 0; }
.tree-node.issue.closed .tree-issue-title { text-decoration-line: line-through; }
.tree-node-text small, .tree-count { font-size: 11px; }
.tree-issue-content { flex: 1; min-width: 0; }
.tree-issue-heading { display: flex; align-items: center; gap: 5px; min-width: 0; height: 18px; }
.tree-issue-heading .tree-node-text { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tree-scroll :deep(.el-tree-node__content:has(.change-new)) { --issue-bg: var(--tf-new-bg); --issue-hover: var(--tf-new-hover); --issue-accent: var(--tf-new-accent); --issue-text: var(--tf-new-text); --issue-badge: var(--tf-new-badge); }
.tree-scroll :deep(.el-tree-node__content:has(.change-changed)) { --issue-bg: var(--tf-changed-bg); --issue-hover: var(--tf-changed-hover); --issue-accent: var(--tf-changed-accent); --issue-text: var(--tf-changed-text); --issue-badge: var(--tf-changed-badge); }
.tree-scroll :deep(.el-tree-node__content:has(.issue-unread)) { background: var(--issue-bg); box-shadow: inset 3px 0 0 var(--issue-accent); }
.tree-scroll :deep(.el-tree-node__content:has(.issue-unread):hover),
.tree-scroll :deep(.el-tree-node.is-current > .el-tree-node__content:has(.issue-unread)) { background: var(--issue-hover); }
.tree-scroll :deep(.el-tree-node.is-current > .el-tree-node__content:has(.issue-unread)),
.tree-scroll :deep(.el-tree-node:focus-visible > .el-tree-node__content:has(.issue-unread)) { outline: 1px solid var(--el-color-primary); outline-offset: -1px; }
.issue-unread .tree-issue-heading { color: var(--tf-text); }
.issue-change-badge { flex-shrink: 0; padding: 0 5px; border: 1px solid var(--issue-accent); border-radius: 3px; background: var(--issue-badge); color: var(--issue-text); font-size: 10px; line-height: 14px; font-weight: 600; }
:deep(.el-tree-node__content:has(.tree-node.issue)) { height: 42px; }
.tree-issue-meta { display: flex; align-items: center; gap: 4px; height: 18px; color: var(--tf-secondary); font-size: 11px; font-weight: normal; }
.tree-assignees { display: inline-flex; align-items: center; gap: 3px; max-width: 42%; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tree-assignees .el-icon { flex-shrink: 0; }
.tree-no-label { color: var(--tf-faint); }
.tree-context-menu { position: fixed; z-index: 3000; width: 180px; padding: 4px; border: 1px solid var(--tf-border); border-radius: 6px; background: var(--tf-surface); box-shadow: 0 4px 16px #0002; }
.tree-context-menu button { display: block; width: 100%; border: 0; border-radius: 3px; padding: 7px 10px; background: transparent; color: var(--tf-text); text-align: left; font: inherit; font-size: 13px; cursor: pointer; }
.tree-context-menu button:hover, .tree-context-menu button:focus-visible { background: var(--tf-selected); outline: none; }
.tree-context-menu button:disabled { color: var(--tf-faint); cursor: not-allowed; }
.tree-context-menu .closed-toggle { display: flex; align-items: center; justify-content: space-between; }
</style>

