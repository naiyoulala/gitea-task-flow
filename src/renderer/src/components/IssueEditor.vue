<script setup lang="ts">
import { computed, nextTick, reactive, ref, watch } from 'vue'
import { ElMessage, ElMessageBox, type InputInstance } from 'element-plus'
import { useWorkspace, plain, unwrap, UiError } from '../store'
import type { Issue, IssueInput } from '../../../shared/types'
import { calendarDate } from '../../../shared/dates'
import { readAttachment, validateFiles } from '../attachmentFiles'
import AttachmentButton from './AttachmentButton.vue'
import { DraftImages } from '../draftImages'
import { labelStyle } from '../labelColors'
import { textSearchKeys, matchesText } from '../textSearch'
import { assigneeSearchKeys, matchesAssignee } from '../assigneeSearch'
const props = defineProps<{ modelValue: boolean; original?: Issue; projectId?: number; milestoneId?: number }>()
const emit = defineEmits<{ 'update:modelValue': [boolean]; saved: [Issue]; dirty: [boolean]; busy: [boolean] }>()
const store = useWorkspace(), saving = ref(false), conflict = ref(false), partialSave = ref(false), preservedDraft = ref(''), baseline = ref<Issue>()
const form = reactive<IssueInput>({ title: '', body: '', project: 0, milestone: 0, assignees: [], labels: [] })
const images = new DraftImages(), createdPending = ref(false)
const bodyInput = ref<InputInstance>()
const pendingImages = computed(() => images.count(form.body))
const initial = ref(''), dirty = computed(() => createdPending.value || JSON.stringify(form) !== initial.value)
const openMilestones = computed(() => (store.snapshot?.milestones || []).filter(m => m.state === 'open'))
const selectedMilestone = computed(() => store.snapshot?.milestones.find(m => m.id === form.milestone) || (baseline.value?.milestone?.id === form.milestone ? baseline.value.milestone : undefined))
const projects = computed(() => {
  const all = store.snapshot?.projects || []
  const options = all.filter(p => !p.is_closed)
  if (form.project && !all.some(p => p.id === form.project)) options.push({ id: form.project, title: `未知项目 #${form.project}`, description: '', is_closed: false })
  return options
})
const selectedProject = computed(() => store.snapshot?.projects.find(p => p.id === form.project))
const assignees = computed(() => {
  const map = new Map((store.snapshot?.assignees || []).map(u => [u.login, u]))
  for (const user of baseline.value?.assignees || []) map.set(user.login, user)
  return [...map.values()]
})
const assigneeQuery = ref('')
const assigneeIndex = computed(() => assignees.value.map(user => ({ user, keys: assigneeSearchKeys(user) })))
const filteredAssignees = computed(() => assigneeIndex.value.filter(item => matchesAssignee(item.keys, assigneeQuery.value)).map(item => item.user))
function filterAssignees(query: string): void { assigneeQuery.value = query }
const labels = computed(() => {
  const options = new Map((store.snapshot?.labels || []).map(label => [label.id, label]))
  for (const label of baseline.value?.labels || []) if (!options.has(label.id)) options.set(label.id, label)
  return [...options.values()]
})
const projectQuery = ref(''), milestoneQuery = ref(''), labelQuery = ref('')
const projectIndex = computed(() => projects.value.map(project => ({ project, keys: textSearchKeys(project.title) })))
const milestoneIndex = computed(() => openMilestones.value.map(milestone => ({ milestone, keys: textSearchKeys(milestone.title) })))
const labelIndex = computed(() => labels.value.map(label => ({ label, keys: textSearchKeys(label.name) })))
const noProjectKeys = textSearchKeys('未分配项目'), noMilestoneKeys = textSearchKeys('未分配里程碑')
function filterProjects(query: string): void { projectQuery.value = query }
function filterMilestones(query: string): void { milestoneQuery.value = query }
function filterLabels(query: string): void { labelQuery.value = query }
function fill(issue?: Issue): void {
  assigneeQuery.value = ''
  projectQuery.value = milestoneQuery.value = labelQuery.value = ''
  baseline.value = issue ? plain(issue) : undefined
  Object.assign(form, { title: issue?.title || '', body: issue?.body || '', project: issue ? issue.project_id || 0 : store.snapshot?.projects.some(p => p.id === props.projectId && !p.is_closed) ? props.projectId! : 0, milestone: issue ? issue.milestone?.id || 0 : openMilestones.value.some(m => m.id === props.milestoneId) ? props.milestoneId : 0, assignees: issue?.assignees?.map(a => a.login) || [], labels: issue?.labels?.map(label => label.id) || [] })
  form.dueDate = calendarDate(issue?.due_date)
  initial.value = JSON.stringify(form)
}
watch(() => props.modelValue, value => { if (value) { images.clear(); createdPending.value = false; fill(props.original); conflict.value = false; partialSave.value = false; preservedDraft.value = '' } else { images.clear(); emit('dirty', false) } })
watch(dirty, value => emit('dirty', props.modelValue && value))
async function pasteImage(event: ClipboardEvent): Promise<void> {
  const files = Array.from(event.clipboardData?.files || [])
  if (!files.length) return
  event.preventDefault()
  await addFiles(files)
}
async function dropFiles(event: DragEvent): Promise<void> {
  const files = Array.from(event.dataTransfer?.files || [])
  if (!files.length) return
  event.preventDefault()
  await addFiles(files)
}
async function addFiles(files: File[]): Promise<void> {
  if (saving.value || !store.canWrite) return
  try { validateFiles(files) } catch (error) { ElMessage.error((error as Error).message); return }
  const textarea = bodyInput.value?.textarea
  let start = textarea?.selectionStart ?? form.body.length, end = textarea?.selectionEnd ?? start
  saving.value = true; emit('busy', true); emit('dirty', true)
  try {
    for (const file of files) {
      const markdown = images.add(await readAttachment(file))
      form.body = form.body.slice(0, start) + markdown + form.body.slice(end)
      start += markdown.length; end = start
    }
    ElMessage.info('附件已加入草稿，保存时上传。')
  } catch (error) { ElMessage.error((error as Error).message) }
  finally { saving.value = false; emit('busy', false); emit('dirty', dirty.value); await nextTick(); if (textarea?.isConnected) { textarea.focus(); textarea.setSelectionRange(start, start) } }
}
async function save(): Promise<boolean> {
  if (saving.value || conflict.value || !store.context || !form.title.trim() || !store.canWrite) return false
  saving.value = true; emit('busy', true)
  try {
    const context = plain(store.context)
    if (!baseline.value && pendingImages.value) {
      // An attachment needs an existing issue. Keep its identity on any later failure.
      baseline.value = unwrap(await window.taskflow.saveIssue(context, { ...plain(form), body: images.withoutPending(form.body) }))
      await store.syncIssueChanges(context)
      createdPending.value = true
      store.acceptIssue(plain(baseline.value), false)
    }
    if (pendingImages.value && baseline.value) await images.upload(() => form.body, body => { form.body = body }, async image => unwrap(await window.taskflow.uploadIssueAttachment(context, baseline.value!.number, image)))
    const result = unwrap(await window.taskflow.saveIssue(context, plain(form), baseline.value ? plain(baseline.value) : undefined))
    await store.syncIssueChanges(context)
    initial.value = JSON.stringify(form); emit('dirty', false); emit('update:modelValue', false); emit('saved', result); ElMessage.success('工作内容已保存'); return true
  } catch (error) { partialSave.value = error instanceof UiError && error.code === 'PARTIAL_SAVE'; conflict.value = partialSave.value || error instanceof UiError && error.code === 'CONFLICT'; ElMessage.error((error as Error).message); return false }
  finally { saving.value = false; emit('busy', false) }
}
async function close(done: () => void): Promise<void> {
  if (saving.value) return
  if (!dirty.value) { done(); return }
  try { await ElMessageBox.confirm(createdPending.value ? `工作内容 #${baseline.value?.number} 已创建，附件或正文尚未全部保存。放弃草稿不会删除已创建的工作内容或附件，是否继续保存？` : '有未保存的工作内容，是否先保存？', '未保存的修改', { confirmButtonText: '保存并关闭', cancelButtonText: '放弃修改', distinguishCancelAndClose: true }); if (await save()) done() }
  catch (action) { if (action === 'cancel') { emit('dirty', false); done() } }
}
async function reload(): Promise<void> {
  if (saving.value || !baseline.value || !store.context) return
  saving.value = true; emit('busy', true)
  try {
    const latest = unwrap(await window.taskflow.detail(plain(store.context), baseline.value.number)).issue
    preservedDraft.value = JSON.stringify(form, null, 2); fill(latest); conflict.value = false; partialSave.value = false
    store.acceptIssue(latest, false)
    ElMessage.info('已载入最新版本，旧草稿保留在下方，可参考合并后保存。')
  } catch (error) { ElMessage.error((error as Error).message) }
  finally { saving.value = false; emit('busy', false) }
}
</script>
<template>
  <el-dialog :model-value="modelValue" :title="original ? `编辑工作内容 #${original.number}` : '新建工作内容'" width="780px" :before-close="close" :close-on-click-modal="false" @update:model-value="emit('update:modelValue', $event)">
    <p v-if="Object.keys(store.workspaces).length > 1" class="muted">Git 仓库：{{ store.context?.repo }}</p>
    <el-alert v-if="createdPending" :title="`工作内容 #${baseline?.number} 已创建，继续保存将补全附件和正文，不会重复新建。`" type="warning" :closable="false"/>
    <el-alert v-if="conflict" :title="partialSave ? '其他字段已保存，标签结果待核对。请加载最新版本；当前草稿已保留。' : '服务端内容发生变化，当前草稿已保留。'" type="warning" :closable="false"><el-button link type="primary" @click="reload">加载最新版本，保留旧草稿供合并</el-button></el-alert>
    <el-form label-position="top" :disabled="saving" @submit.prevent="save">
      <el-form-item label="标题" required><el-input v-model="form.title" maxlength="255" show-word-limit placeholder="描述需要完成的工作" /></el-form-item>
      <div class="form-grid">
        <el-form-item label="项目"><el-select v-model="form.project" filterable :filter-method="filterProjects" @visible-change="projectQuery = ''" aria-label="项目"><template #label="{ label }">{{ selectedProject?.is_closed ? `${selectedProject.title}（已关闭，保留原关联）` : label }}</template><el-option v-show="matchesText(noProjectKeys, projectQuery)" label="未分配项目" :value="0"/><el-option v-for="{ project: p, keys } in projectIndex" v-show="matchesText(keys, projectQuery)" :key="p.id" :label="p.title + (p.is_closed ? '（已关闭）' : '')" :value="p.id"/></el-select></el-form-item>
        <el-form-item label="里程碑"><el-select v-model="form.milestone" filterable :filter-method="filterMilestones" @visible-change="milestoneQuery = ''" aria-label="里程碑"><template #label="{ label }">{{ selectedMilestone?.state === 'closed' ? `${selectedMilestone.title}（已关闭，保留原关联）` : label }}</template><el-option v-show="matchesText(noMilestoneKeys, milestoneQuery)" label="未分配里程碑" :value="0"/><el-option v-for="{ milestone: m, keys } in milestoneIndex" v-show="matchesText(keys, milestoneQuery)" :key="m.id" :label="m.title" :value="m.id"/></el-select></el-form-item>
        <el-form-item label="负责人"><el-select class="assignee-picker" v-model="form.assignees" multiple filterable :reserve-keyword="false" :filter-method="filterAssignees" placeholder="选择负责人" aria-label="负责人" @change="assigneeQuery = ''" @visible-change="assigneeQuery = ''"><el-option v-for="u in filteredAssignees" :key="u.login" :label="u.full_name ? `${u.full_name} (${u.login})` : u.login" :value="u.login"/></el-select></el-form-item>
        <el-form-item label="标签管理"><el-select v-model="form.labels" multiple clearable filterable :reserve-keyword="false" :filter-method="filterLabels" @change="labelQuery = ''" @visible-change="labelQuery = ''" placeholder="选择标签" aria-label="标签管理" no-data-text="当前仓库暂无标签">
          <template #tag="{ data, deleteTag, selectDisabled }"><div v-for="item in data" :key="item.value" class="el-select__selected-item"><el-tag class="gitea-label" :style="labelStyle(labels.find(label => label.id === item.value)?.color)" :closable="!selectDisabled && !item.isDisabled" disable-transitions @close="deleteTag($event, item)"><span class="el-select__tags-text">{{ item.currentLabel }}</span></el-tag></div></template>
          <el-option v-for="{ label, keys } in labelIndex" v-show="matchesText(keys, labelQuery)" :key="label.id" :label="label.name + (label.is_archived ? '（已归档）' : '')" :value="label.id" :disabled="label.is_archived && !form.labels.includes(label.id)"><span class="gitea-label label-chip" :style="labelStyle(label.color)">{{ label.name }}{{ label.is_archived ? '（已归档）' : '' }}</span></el-option>
        </el-select></el-form-item>
        <el-form-item label="截止时间"><el-date-picker v-model="form.dueDate" type="date" format="YYYY-MM-DD" value-format="YYYY-MM-DD" value-on-clear="" placeholder="选择截止日期" aria-label="截止时间"/></el-form-item>
      </div>
      <el-form-item label="工作说明 · Markdown"><el-input ref="bodyInput" v-model="form.body" class="issue-body-editor" type="textarea" :rows="10" placeholder="目标、实施说明、验收标准…（可粘贴或拖入附件）" @paste="pasteImage" @dragover.prevent @drop="dropFiles"/><div class="attachment-toolbar"><AttachmentButton :disabled="saving || !store.canWrite" @files="addFiles"/><span class="image-draft-hint">{{ pendingImages ? `${pendingImages} 个附件待上传，保存时上传到 Gitea` : '支持选择、拖入或粘贴文件（单个 ≤10 MB），保存时上传' }}</span></div></el-form-item>
      <el-collapse v-if="preservedDraft"><el-collapse-item title="冲突前的草稿（供复制和合并）" name="draft"><el-input :model-value="preservedDraft" type="textarea" :rows="8" readonly /></el-collapse-item></el-collapse>
    </el-form>
    <template #footer><el-button :disabled="saving" @click="close(() => emit('update:modelValue', false))">取消</el-button><el-button class="issue-save-button" type="primary" :loading="saving" :disabled="!form.title.trim() || conflict" @click="save">保存</el-button></template>
  </el-dialog>
</template>
<style scoped>
.image-draft-hint{font-size:12px;color:var(--el-text-color-secondary);line-height:1.6;margin-top:5px}
</style>
