<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { useWorkspace, unwrap, plain, UiError } from '../store'
import type { GroupInput, Milestone, Project } from '../../../shared/types'
const props = defineProps<{ modelValue: boolean }>()
const emit = defineEmits<{ 'update:modelValue': [boolean]; dirty: [boolean]; busy: [boolean] }>()
const store = useWorkspace(), kind = ref<'project' | 'milestone'>('project'), editing = ref(false), original = ref<Project | Milestone>(), busy = ref(false), conflict = ref(false), preservedDraft = ref('')
const form = reactive<GroupInput>({ title: '', description: '', dueDate: '' }), initial = ref('')
const dirty = computed(() => editing.value && JSON.stringify(form) !== initial.value)
const rows = computed(() => kind.value === 'project' ? store.snapshot?.projects || [] : store.snapshot?.milestones || [])
function switchKind(value: string | number | boolean | undefined): void { void leave(() => { if (value === 'project' || value === 'milestone') kind.value = value }) }
function beforeClose(done: () => void): void { void leave(done) }
watch(dirty, value => emit('dirty', props.modelValue && value))
watch(() => props.modelValue, value => { if (!value) emit('dirty', false); else { editing.value = false; conflict.value = false } })
function isClosed(row: Project | Milestone): boolean { return 'is_closed' in row ? row.is_closed : row.state === 'closed' }
function edit(row?: Project | Milestone): void {
  original.value = row ? plain(row) : undefined
  Object.assign(form, { title: row?.title || '', description: row?.description || '', dueDate: row && 'due_on' in row && row.due_on && !row.due_on.startsWith('0001') ? row.due_on.slice(0, 10) : '' })
  initial.value = JSON.stringify(form); editing.value = true; conflict.value = false; preservedDraft.value = ''
}
async function save(): Promise<boolean> {
  if (busy.value || !store.context) return false
  busy.value = true; emit('busy', true)
  try {
    const result = unwrap(await window.taskflow.saveGroup(plain(store.context), kind.value, plain(form), original.value ? plain(original.value) : undefined))
    const list = kind.value === 'project' ? store.snapshot!.projects : store.snapshot!.milestones
    const index = list.findIndex(item => item.id === result.id)
    if (index >= 0) list.splice(index, 1, result as Project & Milestone); else list.push(result as Project & Milestone)
    initial.value = JSON.stringify(form); editing.value = false; emit('dirty', false); ElMessage.success('已保存')
    try { await store.refresh() } catch (error) { ElMessage.warning(`保存成功，但刷新失败：${(error as Error).message}`) }
    return true
  } catch (error) { conflict.value = error instanceof UiError && error.code === 'CONFLICT'; ElMessage.error((error as Error).message); return false }
  finally { busy.value = false; emit('busy', false) }
}
async function leave(action: () => void): Promise<void> {
  if (busy.value) return
  if (!dirty.value) { editing.value = false; action(); return }
  try { await ElMessageBox.confirm('有未保存的项目或里程碑修改，是否保存？', '未保存的修改', { confirmButtonText: '保存并继续', cancelButtonText: '放弃修改', distinguishCancelAndClose: true }); if (await save()) action() }
  catch (choice) { if (choice === 'cancel') { editing.value = false; emit('dirty', false); action() } }
}
async function changeState(row: Project | Milestone): Promise<void> {
  if (busy.value || !store.context) return
  busy.value = true; emit('busy', true)
  try {
    const result = unwrap(await window.taskflow.setGroupState(plain(store.context), kind.value, plain(row), !isClosed(row)))
    const list = kind.value === 'project' ? store.snapshot!.projects : store.snapshot!.milestones
    const index = list.findIndex(item => item.id === result.id)
    if (index >= 0) list.splice(index, 1, result as Project & Milestone)
    ElMessage.success('状态已更新')
    try { await store.refresh() } catch (error) { ElMessage.warning(`状态已保存，但刷新失败：${(error as Error).message}`) }
  }
  catch (error) { ElMessage.error((error as Error).message) }
  finally { busy.value = false; emit('busy', false) }
}
async function reload(): Promise<void> {
  const draft = JSON.stringify(form, null, 2)
  try { await store.refresh(); const latest = rows.value.find(row => row.id === original.value?.id); if (!latest) { ElMessage.error('记录已不存在，请关闭后刷新。'); return }; edit(latest); preservedDraft.value = draft }
  catch (error) { ElMessage.error((error as Error).message) }
}
</script>
<template>
  <el-dialog :model-value="modelValue" title="项目与里程碑" width="850px" :close-on-click-modal="false" :before-close="beforeClose" @update:model-value="emit('update:modelValue', $event)">
    <div class="manager-toolbar"><el-radio-group :model-value="kind" :disabled="busy" @update:model-value="switchKind"><el-radio-button value="project">项目</el-radio-button><el-radio-button value="milestone">里程碑</el-radio-button></el-radio-group><el-button v-if="!editing" type="primary" :disabled="!store.canWrite || busy" @click="edit()">新建{{ kind === 'project' ? '项目' : '里程碑' }}</el-button></div>
    <el-alert v-if="kind === 'milestone'" title="里程碑属于整个仓库，修改后将影响所有引用它的项目分组。" type="info" :closable="false" class="mt"/>
    <template v-if="editing">
      <el-alert v-if="conflict" title="服务端内容已变更，草稿已保留。" type="warning" :closable="false"><el-button link @click="reload">加载最新版本，保留旧草稿</el-button></el-alert>
      <el-form label-position="top" class="mt" :disabled="busy"><el-form-item label="名称" required><el-input v-model="form.title" maxlength="255"/></el-form-item><el-form-item label="描述"><el-input v-model="form.description" type="textarea" :rows="5"/></el-form-item><el-form-item v-if="kind === 'milestone'" label="截止日期"><el-date-picker v-model="form.dueDate" type="date" value-format="YYYY-MM-DD" @clear="form.dueDate = ''"/></el-form-item></el-form>
      <el-collapse v-if="preservedDraft"><el-collapse-item title="冲突前的草稿"><el-input :model-value="preservedDraft" type="textarea" :rows="5" readonly/></el-collapse-item></el-collapse>
      <div class="dialog-actions"><el-button :disabled="busy" @click="leave(() => {})">返回列表</el-button><el-button type="primary" :loading="busy" :disabled="!form.title.trim() || conflict" @click="save">保存</el-button></div>
    </template>
    <el-table v-else :data="rows" max-height="460" class="mt" empty-text="暂无记录"><el-table-column prop="title" label="名称" min-width="180"/><el-table-column label="状态" width="100"><template #default="{ row }"><el-tag :type="isClosed(row) ? 'info' : 'success'">{{ isClosed(row) ? '已关闭' : '未关闭' }}</el-tag></template></el-table-column><el-table-column v-if="kind === 'milestone'" label="截止日期" width="130"><template #default="{ row }">{{ row.due_on && !row.due_on.startsWith('0001') ? row.due_on.slice(0, 10) : '—' }}</template></el-table-column><el-table-column label="操作" width="180"><template #default="{ row }"><el-button link type="primary" :disabled="!store.canWrite || busy" @click="edit(row)">编辑</el-button><el-button link :disabled="!store.canWrite || busy" @click="changeState(row)">{{ isClosed(row) ? '重新打开' : '关闭' }}</el-button></template></el-table-column></el-table>
  </el-dialog>
</template>
