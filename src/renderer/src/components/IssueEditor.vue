<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { useWorkspace, plain, unwrap, UiError } from '../store'
import type { Issue, IssueInput } from '../../../shared/types'
const props = defineProps<{ modelValue: boolean; original?: Issue; projectId?: number; milestoneId?: number }>()
const emit = defineEmits<{ 'update:modelValue': [boolean]; saved: [Issue]; dirty: [boolean]; busy: [boolean] }>()
const store = useWorkspace(), saving = ref(false), conflict = ref(false), preservedDraft = ref(''), baseline = ref<Issue>()
const form = reactive<IssueInput>({ title: '', body: '', project: 0, milestone: 0, assignees: [], dueDate: '' })
const initial = ref(''), dirty = computed(() => JSON.stringify(form) !== initial.value)
const projects = computed(() => {
  const options = [...(store.snapshot?.projects || [])]
  if (form.project && !options.some(p => p.id === form.project)) options.push({ id: form.project, title: `未知项目 #${form.project}`, description: '', is_closed: false })
  return options
})
const assignees = computed(() => {
  const map = new Map((store.snapshot?.assignees || []).map(u => [u.login, u]))
  for (const user of baseline.value?.assignees || []) map.set(user.login, user)
  return [...map.values()]
})
function fill(issue?: Issue): void {
  baseline.value = issue ? plain(issue) : undefined
  Object.assign(form, { title: issue?.title || '', body: issue?.body || '', project: issue ? issue.project_id || 0 : props.projectId || 0, milestone: issue ? issue.milestone?.id || 0 : props.milestoneId || 0, assignees: issue?.assignees?.map(a => a.login) || [], dueDate: issue?.due_date?.slice(0, 10) || '' })
  initial.value = JSON.stringify(form)
}
watch(() => props.modelValue, value => { if (value) { fill(props.original); conflict.value = false; preservedDraft.value = '' } else emit('dirty', false) })
watch(dirty, value => emit('dirty', props.modelValue && value))
async function save(): Promise<boolean> {
  if (saving.value || !store.context) return false
  saving.value = true; emit('busy', true)
  try {
    const result = unwrap(await window.taskflow.saveIssue(plain(store.context), plain(form), baseline.value ? plain(baseline.value) : undefined))
    initial.value = JSON.stringify(form); emit('dirty', false); emit('update:modelValue', false); emit('saved', result); ElMessage.success('工作内容已保存'); return true
  } catch (error) { conflict.value = error instanceof UiError && error.code === 'CONFLICT'; ElMessage.error((error as Error).message); return false }
  finally { saving.value = false; emit('busy', false) }
}
async function close(done: () => void): Promise<void> {
  if (saving.value) return
  if (!dirty.value) { done(); return }
  try { await ElMessageBox.confirm('有未保存的工作内容，是否先保存？', '未保存的修改', { confirmButtonText: '保存并关闭', cancelButtonText: '放弃修改', distinguishCancelAndClose: true }); if (await save()) done() }
  catch (action) { if (action === 'cancel') { emit('dirty', false); done() } }
}
async function reload(): Promise<void> {
  if (!baseline.value || !store.context) return
  try {
    const latest = unwrap(await window.taskflow.detail(plain(store.context), baseline.value.number)).issue
    preservedDraft.value = JSON.stringify(form, null, 2); fill(latest); conflict.value = false
    ElMessage.info('已载入最新版本，旧草稿保留在下方，可参考合并后保存。')
  } catch (error) { ElMessage.error((error as Error).message) }
}
</script>
<template>
  <el-dialog :model-value="modelValue" :title="original ? `编辑工作内容 #${original.number}` : '新建工作内容'" width="780px" :before-close="close" :close-on-click-modal="false" @update:model-value="emit('update:modelValue', $event)">
    <el-alert v-if="conflict" title="服务端内容发生变化，当前草稿已保留。" type="warning" :closable="false"><el-button link type="primary" @click="reload">加载最新版本，保留旧草稿供合并</el-button></el-alert>
    <el-form label-position="top" :disabled="saving" @submit.prevent="save">
      <el-form-item label="标题" required><el-input v-model="form.title" maxlength="255" show-word-limit placeholder="描述需要完成的工作" /></el-form-item>
      <div class="form-grid">
        <el-form-item label="项目"><el-select v-model="form.project" filterable><el-option label="未分配项目" :value="0"/><el-option v-for="p in projects" :key="p.id" :label="p.title + (p.is_closed ? '（已关闭）' : '')" :value="p.id"/></el-select></el-form-item>
        <el-form-item label="里程碑"><el-select v-model="form.milestone" filterable><el-option label="未分配里程碑" :value="0"/><el-option v-for="m in store.snapshot?.milestones" :key="m.id" :label="m.title + (m.state === 'closed' ? '（已关闭）' : '')" :value="m.id"/></el-select></el-form-item>
        <el-form-item label="负责人"><el-select v-model="form.assignees" multiple filterable placeholder="选择负责人"><el-option v-for="u in assignees" :key="u.login" :label="u.full_name ? `${u.full_name} (${u.login})` : u.login" :value="u.login"/></el-select></el-form-item>
        <el-form-item label="截止日期"><el-date-picker v-model="form.dueDate" type="date" value-format="YYYY-MM-DD" placeholder="未设置" @clear="form.dueDate = ''"/></el-form-item>
      </div>
      <el-form-item label="工作说明 · Markdown"><el-input v-model="form.body" type="textarea" :rows="10" placeholder="目标、实施说明、验收标准…" /></el-form-item>
      <el-collapse v-if="preservedDraft"><el-collapse-item title="冲突前的草稿（供复制和合并）" name="draft"><el-input :model-value="preservedDraft" type="textarea" :rows="8" readonly /></el-collapse-item></el-collapse>
    </el-form>
    <template #footer><el-button :disabled="saving" @click="close(() => emit('update:modelValue', false))">取消</el-button><el-button type="primary" :loading="saving" :disabled="!form.title.trim() || conflict" @click="save">保存工作内容</el-button></template>
  </el-dialog>
</template>
