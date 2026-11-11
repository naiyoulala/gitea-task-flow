<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { Plus, Refresh, Search, Setting, Folder, Flag, Document, ArrowRight, Connection, SwitchButton, Link, Edit, CircleCheck, User as UserIcon } from '@element-plus/icons-vue'
import { buildTree, filterIssues } from '../../shared/tree'
import type { Issue, IssueFilter, TreeNode } from '../../shared/types'
import { useWorkspace, plain, unwrap } from './store'
import ConnectionDialog from './components/ConnectionDialog.vue'
import IssueEditor from './components/IssueEditor.vue'
import GroupManager from './components/GroupManager.vue'
import MarkdownBody from './components/MarkdownBody.vue'

const store = useWorkspace()
const settings = ref(false), manager = ref(false), editor = ref(false), mutating = ref(false), booting = ref(true)
const editorDirty = ref(false), managerDirty = ref(false), settingsDirty = ref(false), commentDraft = ref('')
const editOriginal = ref<Issue>(), selectedNode = ref<TreeNode>(), repoChoice = ref('')
const filters = reactive<IssueFilter>({ state: 'open', search: '', assignee: '' })
const tree = computed(() => buildTree(store.context?.repo || '', store.snapshot?.issues || [], store.snapshot?.projects || [], store.snapshot?.milestones || [], filters))
const visibleCount = computed(() => tree.value.reduce((sum, item) => sum + item.count, 0))
const pending = computed(() => booting.value || mutating.value || store.busy)
const dirty = computed(() => editorDirty.value || managerDirty.value || settingsDirty.value || !!commentDraft.value.trim())
watch(dirty, value => window.taskflow.setDirty(value))
const selectedVisible = computed(() => !store.issue || filterIssues([store.issue], filters).length > 0)
const projectName = computed(() => store.issue?.project_id ? store.snapshot?.projects.find(p => p.id === store.issue!.project_id)?.title || `未知项目 #${store.issue.project_id}` : '未分配项目')
function report(error: unknown): void { ElMessage.error((error as Error).message || '操作失败，请重试。') }
function onlyMine(value: string | number | boolean): void { filters.assignee = value ? store.user!.login : '' }
function date(value?: string | null): string { return value ? new Date(value).toLocaleString('zh-CN', { hour12: false }) : '—' }
function day(value?: string | null): string { return value && !value.startsWith('0001') ? value.slice(0, 10) : '未设置' }
function overdue(issue: Issue): boolean { return issue.state === 'open' && !!issue.due_date && issue.due_date.slice(0, 10) < new Date().toLocaleDateString('en-CA') }
async function postComment(): Promise<boolean> {
  if (!store.context || !store.issue || mutating.value || !commentDraft.value.trim()) return false
  mutating.value = true
  try {
    const comment = unwrap(await window.taskflow.addComment(plain(store.context), store.issue.number, commentDraft.value))
    store.comments.push(comment); store.issue.comments++; commentDraft.value = ''; ElMessage.success('评论已发表'); return true
  } catch (error) { report(error); return false }
  finally { mutating.value = false }
}
async function guardComment(): Promise<boolean> {
  if (!commentDraft.value.trim()) { commentDraft.value = ''; return true }
  try { await ElMessageBox.confirm('还有未发表的评论，是否先发表？', '未保存的评论', { confirmButtonText: '发表并继续', cancelButtonText: '放弃评论', distinguishCancelAndClose: true }); return await postComment() }
  catch (action) { if (action === 'cancel') { commentDraft.value = ''; return true }; return false }
}
async function selectRepo(repo: string): Promise<void> {
  if (!await guardComment()) { repoChoice.value = store.context?.repo || ''; return }
  selectedNode.value = undefined; filters.assignee = ''; filters.search = ''
  try { await store.select(repo); if (store.config) store.config.repository = repo }
  catch (error) { report(error) }
}
async function afterConnect(): Promise<void> {
  selectedNode.value = undefined; filters.assignee = ''; commentDraft.value = ''
  const preferred = store.config?.repository || 'admin/CFSU_DOC'
  const repo = store.repositories.find(r => r.full_name === preferred) || store.repositories[0]
  repoChoice.value = repo?.full_name || ''
  if (repo) await selectRepo(repo.full_name)
}
async function refresh(): Promise<void> {
  if (!await guardComment()) return
  try { if (!store.context && repoChoice.value) await store.select(repoChoice.value); else { await store.refresh(); if (store.issue) await store.selectIssue(store.issue.number) } }
  catch (error) { report(error) }
}
async function selectNode(node: TreeNode): Promise<void> {
  if (mutating.value || !await guardComment()) return
  selectedNode.value = node
  if (node.kind === 'issue') { try { await store.selectIssue(node.issueNumber!) } catch (error) { report(error) } }
  else store.clearDetail()
}
async function openSettings(): Promise<void> { if (await guardComment()) settings.value = true }
async function logout(): Promise<void> {
  if (!await guardComment()) return
  try { unwrap(await window.taskflow.logout()); store.clear(); store.user = undefined; store.repositories = []; store.config = unwrap(await window.taskflow.config()); repoChoice.value = ''; ElMessage.success('已退出登录') }
  catch (error) { report(error) }
}
async function newIssue(): Promise<void> { if (!await guardComment()) return; editOriginal.value = undefined; editor.value = true }
async function editIssue(): Promise<void> { if (!store.issue || !await guardComment()) return; editOriginal.value = plain(store.issue); editor.value = true }
async function afterSave(issue: Issue): Promise<void> {
  store.acceptIssue(issue)
  try { await store.refresh(); await store.selectIssue(issue.number) } catch (error) { ElMessage.warning(`已保存，但刷新失败：${(error as Error).message}`) }
}
async function changeState(): Promise<void> {
  if (!store.context || !store.issue || !await guardComment()) return
  mutating.value = true
  try {
    const issue = unwrap(await window.taskflow.setIssueState(plain(store.context), plain(store.issue), store.issue.state === 'open' ? 'closed' : 'open'))
    store.acceptIssue(issue); ElMessage.success(issue.state === 'closed' ? '工作内容已关闭' : '工作内容已重新打开')
    try { await store.refresh() } catch (error) { ElMessage.warning(`状态已保存，但刷新失败：${(error as Error).message}`) }
  } catch (error) { report(error) }
  finally { mutating.value = false }
}
async function openExternal(): Promise<void> { if (store.issue) { try { unwrap(await window.taskflow.openExternal(store.issue.html_url)) } catch (error) { report(error) } } }
onMounted(async () => {
  try {
    store.config = unwrap(await window.taskflow.config())
    if (store.config.hasPassword) {
      const data = unwrap(await window.taskflow.connect()); store.user = data.user; store.repositories = data.repositories; store.config = data.config
      await afterConnect()
    }
  } catch (error) { report(error); settings.value = true }
  finally { booting.value = false }
})
</script>

<template>
  <div class="app-shell">
    <header class="app-header">
      <div class="brand"><div class="brand-icon"><el-icon :size="24"><Connection/></el-icon></div><div><strong>工作管理</strong><span>GITEA TASK FLOW</span></div></div>
      <div class="header-separator"></div><span class="workspace-label">团队工作空间</span>
      <div class="header-right"><span v-if="store.user" class="connection-status"><i></i>已连接 Gitea</span><span v-if="store.user" class="user-chip"><el-icon><UserIcon/></el-icon>{{ store.user.login }}</span><el-button :icon="Setting" :disabled="pending" @click="openSettings">连接设置</el-button><el-button v-if="store.user" :icon="SwitchButton" text :disabled="pending" aria-label="退出登录" @click="logout"/></div>
    </header>

    <main v-if="!store.user" class="welcome" v-loading="booting">
      <div class="welcome-copy"><span class="eyebrow">从项目到每一项工作</span><h1>让团队工作<br/>清晰、有序。</h1><p>将 Gitea 仓库里的项目、里程碑和工作内容<br/>整合到一个专注的桌面工作空间。</p><el-button type="primary" size="large" :icon="Connection" @click="settings = true">连接 Gitea 仓库</el-button><small>项目视图 · 工作协作 · 进度跟踪</small></div>
      <div class="welcome-preview"><div class="preview-top"><span class="preview-dot"></span>工作空间 <span class="preview-badge">三级视图</span></div><div class="preview-project"><el-icon><Folder/></el-icon>项目</div><div class="preview-milestone"><el-icon><Flag/></el-icon>里程碑</div><div class="preview-task"><span class="task-dot"></span>梳理需求与实施计划 <span>进行中</span></div><div class="preview-task"><span class="task-dot"></span>协作推进与交付验收 <span>进行中</span></div><div class="preview-bottom"><el-icon><CircleCheck/></el-icon> 每一项工作，都有清晰的归属</div></div>
    </main>

    <main v-else class="workspace">
      <section class="toolbar">
        <el-select v-model="repoChoice" class="repo-select" filterable placeholder="选择仓库" :disabled="pending" @change="selectRepo"><template #prefix><el-icon><Folder/></el-icon></template><el-option v-for="repo in store.repositories" :key="repo.id" :label="repo.full_name" :value="repo.full_name"/></el-select>
        <div class="toolbar-divider"></div>
        <el-input v-model="filters.search" :prefix-icon="Search" clearable placeholder="搜索标题、编号、正文" class="search-input"/>
        <el-select v-model="filters.state" class="state-select"><el-option label="未关闭" value="open"/><el-option label="全部状态" value="all"/><el-option label="已关闭" value="closed"/></el-select>
        <el-select v-model="filters.assignee" class="assignee-select" clearable filterable placeholder="所有负责人"><el-option v-for="u in store.snapshot?.assignees" :key="u.login" :label="u.full_name || u.login" :value="u.login"/></el-select>
        <el-checkbox :model-value="filters.assignee === store.user.login" @update:model-value="onlyMine">指派给我</el-checkbox>
        <el-button :icon="Refresh" :loading="store.busy" :disabled="mutating || !repoChoice" @click="refresh">刷新</el-button>
      </section>
      <el-alert v-if="store.stale" title="刷新失败，当前显示上次完整数据。请检查网络后重试。" type="warning" :closable="false"/>
      <el-alert v-if="store.snapshot?.repository.archived" title="仓库已归档，当前为只读模式。" type="info" :closable="false"/>
      <section class="workspace-panels">
        <aside class="tree-panel" v-loading="store.busy">
          <div class="panel-heading"><div><strong>工作目录</strong><span>{{ visibleCount }} 项工作内容</span></div><div class="tree-actions"><el-tooltip content="项目与里程碑"><el-button :icon="Folder" circle size="small" aria-label="项目与里程碑" :disabled="pending || !store.snapshot" @click="manager = true"/></el-tooltip><el-tooltip content="新建工作内容"><el-button type="primary" :icon="Plus" circle size="small" aria-label="新建工作内容" :disabled="pending || !store.canWrite" @click="newIssue"/></el-tooltip></div></div>
          <div class="tree-legend">项目 <el-icon><ArrowRight/></el-icon> 里程碑 <el-icon><ArrowRight/></el-icon> 工作内容</div>
          <div class="tree-scroll">
            <el-tree v-if="tree.length" :data="tree" node-key="key" :default-expand-all="true" :expand-on-click-node="false" highlight-current :indent="18" @node-click="selectNode">
              <template #default="{ data }"><div class="tree-node" :class="[data.kind, { closed: data.state === 'closed' }]" :title="data.label"><el-icon v-if="data.kind === 'project'" class="folder-icon"><Folder/></el-icon><el-icon v-else-if="data.kind === 'milestone'" class="milestone-icon"><Flag/></el-icon><span v-else class="task-dot" :class="{ complete: data.state === 'closed' }"></span><span class="tree-node-text"><small v-if="data.kind === 'issue'">#{{ data.issueNumber }}</small>{{ data.label }}</span><span v-if="data.kind !== 'issue'" class="tree-count">{{ data.count }}</span></div></template>
            </el-tree>
            <el-empty v-else :image-size="72" :description="store.snapshot ? '没有符合筛选的工作内容' : '选择仓库或刷新以加载数据'"/>
          </div>
          <div class="tree-footer"><span class="sync-dot" :class="{ stale: store.stale }"></span>{{ store.syncedAt ? `更新于 ${store.syncedAt}` : '等待同步' }}<span>Gitea API</span></div>
        </aside>
        <section class="detail-panel" v-loading="store.detailLoading">
          <template v-if="store.issue">
            <div class="detail-breadcrumb">{{ projectName }}<el-icon><ArrowRight/></el-icon>{{ store.issue.milestone?.title || '未分配里程碑' }}<el-icon><ArrowRight/></el-icon>#{{ store.issue.number }}<el-button text :icon="Link" class="external-button" @click="openExternal">在 Gitea 中打开</el-button></div>
            <div class="detail-scroll">
              <el-alert v-if="!selectedVisible" title="此工作内容不符合当前筛选条件，已从左侧目录隐藏。" type="info" :closable="false"/>
              <div class="issue-title-row"><el-tag :type="store.issue.state === 'open' ? 'success' : 'info'" effect="light">{{ store.issue.state === 'open' ? '未关闭' : '已关闭' }}</el-tag><span class="issue-id">工作内容 #{{ store.issue.number }}</span></div>
              <h2>{{ store.issue.title }}</h2>
              <div class="issue-byline"><span>{{ store.issue.user.full_name || store.issue.user.login }} 创建于 {{ date(store.issue.created_at) }}</span><div><el-button size="small" :icon="Edit" :disabled="pending || !store.canWrite" @click="editIssue">编辑</el-button><el-button size="small" :disabled="pending || !store.canWrite" @click="changeState">{{ store.issue.state === 'open' ? '关闭工作内容' : '重新打开' }}</el-button></div></div>
              <div class="metadata-grid"><div><label>负责人</label><span>{{ store.issue.assignees?.map(u => u.full_name || u.login).join('、') || '未指派' }}</span></div><div><label>截止日期</label><span :class="{ overdue: overdue(store.issue) }">{{ day(store.issue.due_date) }}<small v-if="overdue(store.issue)"> · 已逾期</small></span></div><div><label>所属项目</label><span>{{ projectName }}</span></div><div><label>里程碑</label><span>{{ store.issue.milestone?.title || '未分配里程碑' }}</span></div><div class="label-row"><label>标签</label><span v-if="!store.issue.labels?.length" class="muted">暂无标签</span><el-tag v-for="label in store.issue.labels" :key="label.id" size="small" effect="plain">{{ label.name }}</el-tag></div></div>
              <div class="section-label">工作说明</div><MarkdownBody v-if="store.issue.body" :text="store.issue.body" :base-url="store.issue.html_url"/><p v-else class="empty-description">暂无工作说明，点击编辑补充目标与实施细节。</p>
              <div class="comments-heading"><strong>讨论与进展 <span>{{ store.comments.length }}</span></strong><span>更新于 {{ date(store.issue.updated_at) }}</span></div>
              <article v-for="comment in store.comments" :key="comment.id" class="comment"><div class="comment-avatar">{{ comment.user.login.slice(0, 1).toUpperCase() }}</div><div class="comment-content"><div class="comment-meta"><strong>{{ comment.user.full_name || comment.user.login }}</strong><time>{{ date(comment.created_at) }}</time></div><MarkdownBody :text="comment.body" :base-url="store.issue.html_url"/></div></article>
              <p v-if="!store.comments.length" class="empty-description">还没有讨论，记录第一条工作进展吧。</p>
              <div class="comment-editor"><el-input v-model="commentDraft" type="textarea" :rows="4" placeholder="记录进展、提出问题或补充说明…（支持 Markdown）" :disabled="pending || !store.canWrite"/><div><span>支持 Markdown 格式</span><el-button type="primary" :loading="mutating" :disabled="pending || !store.canWrite || !commentDraft.trim()" @click="postComment">发表评论</el-button></div></div>
            </div>
          </template>
          <div v-else class="detail-placeholder"><div class="placeholder-icon"><Document/></div><h2>{{ selectedNode ? selectedNode.label : '从左侧选择一项工作' }}</h2><p>{{ selectedNode ? `当前分组包含 ${selectedNode.count} 项工作内容，展开目录查看详情。` : '按项目和里程碑浏览，在这里查看详情、更新进展。' }}</p><el-button v-if="selectedNode" type="primary" plain :disabled="pending || !store.canWrite" :icon="Plus" @click="newIssue">在此分组新建工作内容</el-button><div class="placeholder-path"><span>项目</span><el-icon><ArrowRight/></el-icon><span>里程碑</span><el-icon><ArrowRight/></el-icon><span>工作内容</span></div></div>
        </section>
      </section>
    </main>
    <ConnectionDialog v-model="settings" @connected="afterConnect" @dirty="settingsDirty = $event"/>
    <IssueEditor v-model="editor" :original="editOriginal" :project-id="selectedNode?.projectId" :milestone-id="selectedNode?.milestoneId" @saved="afterSave" @dirty="editorDirty = $event" @busy="mutating = $event"/>
    <GroupManager v-model="manager" @dirty="managerDirty = $event" @busy="mutating = $event"/>
  </div>
</template>
