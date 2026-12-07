<script setup lang="ts">
import { computed, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { ArrowLeft, Download, Folder, Flag, User as UserIcon } from '@element-plus/icons-vue'
import type { TreeNode } from '../../../shared/types'
import type { ProjectOption } from '../../../shared/tree'
import { dashboardGroups } from '../../../shared/tree'
import { milestoneTiming } from '../../../shared/milestones'
import { localDay } from '../../../shared/dates'
import IssueDeadline from './IssueDeadline.vue'
import { labelStyle } from '../labelColors'
import { useWorkspace, unwrap } from '../store'
import { dashboardJpeg } from '../dashboardImage'
import { dashboardMarkdown } from '../dashboardMarkdown'
import { vDashboardMasonry } from '../dashboardMasonry'

const props = defineProps<{ tree: TreeNode[]; today: Date; projects: ProjectOption[]; projectKeys: string[]; pending: boolean }>()
const emit = defineEmits<{
  'update:projectKeys': [value: string[]]
  select: [node: TreeNode]
  back: []
}>()
const store = useWorkspace()
const todayDate = computed(() => localDay(props.today))
const dashboardElement = ref<HTMLElement>()
const exporting = ref<'md' | 'jpg'>()
async function exportDashboard(format: 'md' | 'jpg'): Promise<void> {
  if (exporting.value || props.pending || !dashboardElement.value) return
  exporting.value = format
  try {
    const markdown = format === 'md'
    const saved = markdown
      ? unwrap(await window.taskflow.saveDashboardMarkdown(dashboardMarkdown(layout.value, change)))
      : unwrap(await window.taskflow.saveDashboardImage(await dashboardJpeg(dashboardElement.value)))
    const name = markdown ? '看板 Markdown' : '看板图片'
    if (saved) ElMessage.success(__WEB_APP__ ? `${name}已生成，请在浏览器下载中查看。` : `${name}已保存`)
  } catch (error) { ElMessage.error((error as Error).message || '导出失败，请重试。') }
  finally { exporting.value = undefined }
}
// Reuse the directory's filtered nodes and ordering, including repository-qualified keys.
const layout = computed(() => dashboardGroups(props.tree))
const projects = computed(() => layout.value.projects)
const groups = computed(() => layout.value.groups)
const issues = computed(() => layout.value.issues)
const openCount = computed(() => layout.value.openCount)
function change(node: TreeNode) {
  return node.state === 'open' && node.issueId !== undefined ? store.localChanges[node.repo || store.context?.repo || '']?.items[node.issueId] : undefined
}
function projectChanged(value: unknown): void {
  emit('update:projectKeys', Array.isArray(value) ? value.filter((key): key is string => typeof key === 'string') : [])
}
</script>

<template>
  <section ref="dashboardElement" class="work-dashboard" aria-label="数据看板" v-loading="store.busy">
    <div class="dashboard-heading">
      <div><h1>数据看板</h1><p>当前工作目录 · 每个项目集中展示 · 按里程碑分组</p></div>
      <div class="dashboard-actions" data-export-ignore>
        <el-select :model-value="projectKeys" multiple collapse-tags collapse-tags-tooltip filterable clearable placeholder="全部项目" aria-label="看板筛选项目" @update:model-value="projectChanged">
          <el-option v-for="project in props.projects" :key="project.key" :label="project.title" :value="project.key"/>
        </el-select>
        <el-button :icon="Download" :loading="exporting === 'md'" :disabled="pending || !issues.length || !!exporting" @click="exportDashboard('md')">导出Markdown</el-button>
        <el-button :icon="Download" :loading="exporting === 'jpg'" :disabled="pending || !issues.length || !!exporting" @click="exportDashboard('jpg')">导出 JPEG</el-button>
        <el-button :icon="ArrowLeft" @click="emit('back')">返回工作目录</el-button>
      </div>
    </div>
    <div class="dashboard-summary" aria-label="当前筛选统计">
      <span><strong>{{ issues.length }}</strong> 项工作内容</span>
      <span><i class="task-dot"></i><strong>{{ openCount }}</strong> 未关闭</span>
      <span><i class="task-dot complete"></i><strong>{{ issues.length - openCount }}</strong> 已关闭</span>
      <span>{{ projects.length }} 个项目 · {{ groups.length }} 个里程碑分组</span>
      <span class="dashboard-sync">{{ store.syncedAt ? `更新于 ${store.syncedAt}` : '等待同步' }}</span>
    </div>
    <div v-if="groups.length" v-dashboard-masonry class="dashboard-grid">
      <section v-for="project in projects" :key="project.key" class="dashboard-group" :data-project-key="project.key">
        <header class="dashboard-group-heading">
          <div v-if="project.repo" class="dashboard-repo">{{ project.repo }}</div>
          <h2><el-icon><Folder/></el-icon>{{ project.label }}<span>{{ project.count }} 项</span></h2>
        </header>
        <section v-for="milestone in project.children" :key="milestone.key" class="dashboard-milestone">
          <h3 :class="milestoneTiming(milestone.dueDate, today)"><el-icon><Flag/></el-icon>{{ milestone.label }}<span>{{ milestone.count }} 项</span></h3>
          <ul class="dashboard-issues">
            <li v-for="node in milestone.children" :key="node.key">
              <button class="dashboard-issue" :class="[change(node) ? `change-${change(node)?.kind}` : '', { closed: node.state === 'closed' }]" :data-repo="node.repo || store.context?.repo" :data-issue-number="node.issueNumber" :disabled="pending" @click="emit('select', node)">
                <span class="dashboard-issue-title"><span class="dashboard-number">#{{ node.issueNumber }}</span>{{ node.label }}</span>
                <span class="dashboard-issue-meta">
                  <span class="dashboard-state"><i class="task-dot" :class="{ complete: node.state === 'closed' }"></i>{{ node.state === 'closed' ? '已关闭' : '未关闭' }}</span>
                  <IssueDeadline v-if="node.dueDate" :day="node.dueDate" :state="node.state" :today="todayDate" show-date/>
                  <span class="dashboard-assignees"><el-icon><UserIcon/></el-icon>{{ node.assignees?.map(user => user.full_name || user.login).join('、') || '未指派' }}</span>
                  <span v-if="change(node)" class="dashboard-change">{{ change(node)?.kind === 'new' ? '新增' : '有变更' }}</span>
                </span>
                <span v-if="node.labels?.length" class="dashboard-labels"><span v-for="label in node.labels" :key="label.id" class="gitea-label" :style="labelStyle(label.color)">{{ label.name }}</span></span>
              </button>
            </li>
          </ul>
        </section>
      </section>
    </div>
    <el-empty v-else :image-size="80" description="没有符合筛选的工作内容，可调整顶部筛选或项目范围"/>
  </section>
</template>

<style scoped>
.work-dashboard { padding: 14px 16px 20px; color: var(--tf-text); }
.dashboard-heading { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 16px; margin-bottom: 16px; }
.dashboard-heading h1 { margin: 0; font-size: 23px; font-weight: 600; }
.dashboard-heading p { margin: 6px 0 0; font-size: 12px; color: var(--tf-muted); }
.dashboard-actions { display: flex; flex-wrap: wrap; gap: 10px; }
.dashboard-actions .el-select { width: 220px; }
.dashboard-summary { display: flex; align-items: center; flex-wrap: wrap; gap: 12px 24px; padding: 14px 16px; margin-bottom: 18px; border: 1px solid var(--tf-border); border-radius: 8px; background: var(--tf-surface); color: var(--tf-secondary); font-size: 12px; }
.dashboard-summary > span { display: inline-flex; align-items: center; gap: 6px; }
.dashboard-summary strong { font-size: 20px; color: var(--tf-text); font-weight: 600; }
.dashboard-sync { margin-left: auto; flex-shrink: 0; white-space: nowrap; color: var(--tf-muted); }
.dashboard-grid { display: grid; align-items: start; column-gap: 14px; }
.dashboard-group { grid-row: 1; border: 1px solid var(--tf-border); border-radius: 8px; background: var(--tf-surface); overflow: hidden; }
.dashboard-group-heading { padding: 12px; border-bottom: 1px solid var(--tf-divider); background: var(--tf-surface-soft); }
.dashboard-repo { margin-bottom: 5px; color: var(--tf-muted); font-size: 11px; overflow-wrap: anywhere; }
.dashboard-group h2, .dashboard-group h3 { display: flex; align-items: center; gap: 7px; margin: 0; font-size: 14px; font-weight: 600; overflow-wrap: anywhere; }
.dashboard-group h2 .el-icon { color: var(--tf-accent-text); }
.dashboard-group h3 { padding: 10px 12px; font-size: 12px; font-weight: 400; color: var(--tf-secondary); background: var(--tf-surface-soft); border-bottom: 1px solid var(--tf-divider); }
.dashboard-group h2 > span, .dashboard-group h3 > span { flex-shrink: 0; margin-left: auto; color: var(--tf-muted); font-size: 11px; font-weight: 400; }
.dashboard-milestone + .dashboard-milestone { border-top: 1px solid var(--tf-border); }
.dashboard-group h3.overdue { color: var(--tf-milestone-overdue); }
.dashboard-group h3.this-week { color: var(--tf-milestone-week); }
.dashboard-issues { list-style: none; margin: 0; padding: 4px; }
.dashboard-issues li + li { border-top: 1px solid var(--tf-divider); }
.dashboard-issue { display: block; width: 100%; border: 0; border-radius: 4px; padding: 10px 8px; text-align: left; color: var(--tf-text); background: transparent; cursor: pointer; }
.dashboard-issue:hover { background: var(--tf-hover); }
.dashboard-issue:focus-visible { outline: 2px solid var(--el-color-primary); outline-offset: -2px; }
.dashboard-issue:disabled { cursor: wait; }
.dashboard-issue-title { display: block; font-size: 13px; line-height: 1.6; white-space: normal; overflow-wrap: anywhere; }
.dashboard-number { margin-right: 7px; color: var(--tf-muted); font-size: 11px; }
.dashboard-issue-meta { display: flex; align-items: baseline; flex-wrap: wrap; gap: 4px 10px; margin-top: 4px; color: var(--tf-secondary); font-size: 11px; line-height: 1.6; }
.dashboard-state { display: inline-flex; align-items: center; gap: 5px; }
.dashboard-assignees { overflow-wrap: anywhere; }
.dashboard-assignees .el-icon { margin-right: 3px; vertical-align: middle; }
.dashboard-labels { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 5px; }
.dashboard-labels > span { padding: 1px 5px; border-radius: 3px; font-size: 11px; line-height: 1.5; overflow-wrap: anywhere; }
.dashboard-issue.closed .dashboard-issue-title { color: var(--tf-muted); }
.dashboard-issue.change-new { background: var(--tf-new-bg); box-shadow: inset 3px 0 var(--tf-new-accent); }
.dashboard-issue.change-changed { background: var(--tf-changed-bg); box-shadow: inset 3px 0 var(--tf-changed-accent); }
.dashboard-issue.change-new:hover { background: var(--tf-new-hover); }
.dashboard-issue.change-changed:hover { background: var(--tf-changed-hover); }
.dashboard-change { border: 1px solid currentColor; border-radius: 3px; padding: 0 4px; }
.change-new .dashboard-change { color: var(--tf-new-text); background-color: var(--tf-new-badge); }
.change-changed .dashboard-change { color: var(--tf-changed-text); background-color: var(--tf-changed-badge); }
@media (max-width: 700px) { .work-dashboard { padding: 10px 6px; } }
</style>
