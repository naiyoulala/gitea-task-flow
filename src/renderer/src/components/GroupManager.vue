<script setup lang="ts">
import { computed, nextTick, reactive, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { useWorkspace, unwrap, plain, UiError } from '../store'
import type { GroupInput, Label, Milestone, Project } from '../../../shared/types'
import { fridayMilestone } from '../../../shared/milestones'
type Row = Project | Milestone | Label
const props = defineProps<{ modelValue: boolean }>()
const emit = defineEmits<{ 'update:modelValue': [boolean]; dirty: [boolean]; busy: [boolean] }>()
const store = useWorkspace(), kind = ref<'project' | 'milestone' | 'label'>('project'), editing = ref(false), original = ref<Row>(), busy = ref(false), conflict = ref(false), preservedDraft = ref('')
const form = reactive<GroupInput & { color: string; isArchived: boolean }>({ title: '', description: '', dueDate: '', color: '#409eff', isArchived: false }), initial = ref('')
const dirty = computed(() => editing.value && JSON.stringify(form) !== initial.value)
const rows = computed<Row[]>(() => kind.value === 'project' ? store.snapshot?.projects || [] : kind.value === 'milestone' ? store.snapshot?.milestones || [] : store.snapshot?.labels || [])
const kindName = computed(() => ({ project: '项目', milestone: '里程碑', label: '标签' })[kind.value])
const newMilestone = computed(() => kind.value === 'milestone' && !original.value)
const fridayPicker = ref<{ handleOpen: () => void }>()
const weeklyMilestone = computed(() => fridayMilestone(form.title))
const valid = computed(() => newMilestone.value ? !!weeklyMilestone.value : !!form.title.trim() && (kind.value !== 'label' || /^#?[a-f\d]{6}$/i.test(form.color)))
function disableNonFriday(date: Date): boolean { return date.getDay() !== 5 }
function selectFriday(): void { Object.assign(form, weeklyMilestone.value || { title: '', description: '', dueDate: '' }) }
function color(value: string): string { return /^#?[a-f\d]{6}$/i.test(value) ? `#${value.replace(/^#/, '')}` : '#409eff' }
function switchKind(value: string | number | boolean | undefined): void { void leave(() => { if (value === 'project' || value === 'milestone' || value === 'label') kind.value = value }) }
function beforeClose(done: () => void): void { void leave(done) }
watch(dirty, value => emit('dirty', props.modelValue && value))
watch(() => props.modelValue, value => { if (!value) emit('dirty', false); else { editing.value = false; conflict.value = false } })
function isClosed(row: Row): boolean { return 'name' in row ? !!row.is_archived : 'is_closed' in row ? row.is_closed : row.state === 'closed' }
function edit(row?: Row): void {
  original.value = row ? plain(row) : undefined
  Object.assign(form, { title: row ? 'name' in row ? row.name : row.title : '', description: row?.description || '', dueDate: row && 'due_on' in row && row.due_on && !row.due_on.startsWith('0001') ? row.due_on.slice(0, 10) : '', color: row && 'color' in row ? color(row.color) : '#409eff', isArchived: row && 'name' in row ? !!row.is_archived : false })
  initial.value = JSON.stringify(form); editing.value = true; conflict.value = false; preservedDraft.value = ''
  if (newMilestone.value) void nextTick(() => fridayPicker.value?.handleOpen())
}
async function save(): Promise<boolean> {
  if (busy.value || conflict.value || !valid.value || !store.context || !store.canWrite) return false
  busy.value = true; emit('busy', true)
  try {
    if (kind.value === 'label') {
      store.acceptLabel(unwrap(await window.taskflow.saveLabel(plain(store.context), { name: form.title, color: form.color, description: form.description, isArchived: form.isArchived }, original.value ? plain(original.value as Label) : undefined)))
    } else {
      const input = newMilestone.value ? weeklyMilestone.value! : { title: form.title, description: form.description, dueDate: form.dueDate }
      const result = unwrap(await window.taskflow.saveGroup(plain(store.context), kind.value, input, original.value ? plain(original.value as Project | Milestone) : undefined))
      const list = kind.value === 'project' ? store.snapshot!.projects : store.snapshot!.milestones
      const index = list.findIndex(item => item.id === result.id)
      if (index >= 0) list.splice(index, 1, result as Project & Milestone); else list.push(result as Project & Milestone)
    }
    initial.value = JSON.stringify(form); editing.value = false; emit('dirty', false); ElMessage.success('已保存')
    try { await store.refresh() } catch (error) { ElMessage.warning(`保存成功，但刷新失败：${(error as Error).message}`) }
    return true
  } catch (error) { conflict.value = error instanceof UiError && error.code === 'CONFLICT'; ElMessage.error((error as Error).message); return false }
  finally { busy.value = false; emit('busy', false) }
}
async function leave(action: () => void): Promise<void> {
  if (busy.value) return
  if (!dirty.value) { editing.value = false; action(); return }
  try { await ElMessageBox.confirm('有未保存的配置修改，是否保存？', '未保存的修改', { confirmButtonText: '保存并继续', cancelButtonText: '放弃修改', distinguishCancelAndClose: true }); if (await save()) action() }
  catch (choice) { if (choice === 'cancel') { editing.value = false; emit('dirty', false); action() } }
}
async function changeState(row: Row): Promise<void> {
  if (busy.value || !store.context || !store.canWrite) return
  busy.value = true; emit('busy', true)
  try {
    if (kind.value === 'label' && 'name' in row) {
      store.acceptLabel(unwrap(await window.taskflow.saveLabel(plain(store.context), { name: row.name, color: row.color, description: row.description || '', isArchived: !row.is_archived }, plain(row))))
    } else if (kind.value !== 'label' && !('name' in row)) {
      const result = unwrap(await window.taskflow.setGroupState(plain(store.context), kind.value, plain(row), !isClosed(row)))
      const list = kind.value === 'project' ? store.snapshot!.projects : store.snapshot!.milestones
      const index = list.findIndex(item => item.id === result.id)
      if (index >= 0) list.splice(index, 1, result as Project & Milestone)
    }
    ElMessage.success('状态已更新')
    try { await store.refresh() } catch (error) { ElMessage.warning(`状态已保存，但刷新失败：${(error as Error).message}`) }
  }
  catch (error) { ElMessage.error((error as Error).message) }
  finally { busy.value = false; emit('busy', false) }
}
async function reload(): Promise<void> {
  if (busy.value) return
  const draft = JSON.stringify(form, null, 2)
  busy.value = true; emit('busy', true)
  try { await store.refresh(); const latest = rows.value.find(row => row.id === original.value?.id); if (!latest) { ElMessage.error('记录已不存在，请关闭后刷新。'); return }; edit(latest); preservedDraft.value = draft }
  catch (error) { ElMessage.error((error as Error).message) }
  finally { busy.value = false; emit('busy', false) }
}
</script>
<template>
  <el-dialog :model-value="modelValue" :title="Object.keys(store.workspaces).length > 1 ? `项目配置 · ${store.context?.repo}` : '项目配置'" width="850px" :close-on-click-modal="false" :before-close="beforeClose" @update:model-value="emit('update:modelValue', $event)">
    <div class="manager-toolbar"><el-radio-group :model-value="kind" :disabled="busy" @update:model-value="switchKind"><el-radio-button value="project">项目</el-radio-button><el-radio-button value="milestone">里程碑</el-radio-button><el-radio-button value="label">标签</el-radio-button></el-radio-group><el-button v-if="!editing" type="primary" :disabled="!store.canWrite || busy" @click="edit()">新建{{ kindName }}</el-button></div>
    <el-alert v-if="kind === 'milestone'" title="里程碑属于整个仓库，修改后将影响所有引用它的项目分组。" type="info" :closable="false" class="mt"/>
    <el-alert v-if="kind === 'label'" title="标签属于当前仓库，修改后影响所有使用它的工作内容；归档会保留已有标记，恢复后可重新选用。" type="info" :closable="false" class="mt"/>
    <template v-if="editing">
      <el-alert v-if="conflict" title="服务端内容已变更，草稿已保留。" type="warning" :closable="false"><el-button link @click="reload">加载最新版本，保留旧草稿</el-button></el-alert>
      <el-form label-position="top" class="mt" :disabled="busy" @submit.prevent="save">
        <template v-if="newMilestone">
          <el-form-item label="选择周五" required><el-date-picker ref="fridayPicker" v-model="form.title" type="date" format="YYYY-MM-DD" value-format="YYYY-MM-DD" :disabled-date="disableNonFriday" :editable="false" placeholder="请选择周五" aria-label="选择周五" @change="selectFriday"/></el-form-item>
          <div class="milestone-preview"><div>名称：<strong>{{ weeklyMilestone?.title || '请选择周五' }}</strong></div><div>截止日期（周日）：<strong>{{ weeklyMilestone?.dueDate || '—' }}</strong></div><div>描述：留空</div></div>
        </template>
        <el-form-item v-else label="名称" required><el-input v-model="form.title" maxlength="255" aria-label="配置名称"/></el-form-item>
        <el-form-item v-if="kind === 'label'" label="颜色" required><div class="label-color-editor"><el-color-picker v-model="form.color" color-format="hex" :predefine="['#409eff', '#67c23a', '#e6a23c', '#f56c6c', '#9b59b6', '#909399']"/><el-input v-model="form.color" placeholder="#409eff" maxlength="7" aria-label="标签颜色"/><span class="label-preview"><i :style="{ backgroundColor: color(form.color) }"></i>{{ form.title || '标签预览' }}</span></div></el-form-item>
        <el-form-item v-if="!newMilestone" label="描述"><el-input v-model="form.description" type="textarea" :rows="5" aria-label="配置描述"/></el-form-item>
        <el-form-item v-if="kind === 'milestone' && !newMilestone" label="截止日期"><el-date-picker v-model="form.dueDate" type="date" value-format="YYYY-MM-DD" @clear="form.dueDate = ''"/></el-form-item>
        <el-form-item v-if="kind === 'label'"><el-checkbox v-model="form.isArchived">归档标签</el-checkbox></el-form-item>
      </el-form>
      <el-collapse v-if="preservedDraft"><el-collapse-item title="冲突前的草稿"><el-input :model-value="preservedDraft" type="textarea" :rows="5" readonly/></el-collapse-item></el-collapse>
      <div class="dialog-actions"><el-button :disabled="busy" @click="leave(() => {})">返回列表</el-button><el-button type="primary" :loading="busy" :disabled="!valid || conflict || !store.canWrite" @click="save">保存</el-button></div>
    </template>
    <el-table v-else :data="rows" max-height="460" class="mt" empty-text="暂无记录">
      <el-table-column label="名称" min-width="180"><template #default="{ row }"><span v-if="kind === 'label'" class="label-preview"><i :style="{ backgroundColor: color(row.color) }"></i>{{ row.name }}</span><span v-else>{{ row.title }}</span></template></el-table-column>
      <el-table-column v-if="kind === 'label'" prop="description" label="描述" min-width="180" show-overflow-tooltip/>
      <el-table-column label="状态" width="100"><template #default="{ row }"><el-tag :type="isClosed(row) ? 'info' : 'success'">{{ kind === 'label' ? isClosed(row) ? '已归档' : '可使用' : isClosed(row) ? '已关闭' : '未关闭' }}</el-tag></template></el-table-column>
      <el-table-column v-if="kind === 'milestone'" label="截止日期" width="130"><template #default="{ row }">{{ row.due_on && !row.due_on.startsWith('0001') ? row.due_on.slice(0, 10) : '—' }}</template></el-table-column>
      <el-table-column label="操作" width="180"><template #default="{ row }"><el-button link type="primary" :disabled="!store.canWrite || busy" @click="edit(row)">编辑</el-button><el-button link :disabled="!store.canWrite || busy" @click="changeState(row)">{{ kind === 'label' ? isClosed(row) ? '恢复' : '归档' : isClosed(row) ? '重新打开' : '关闭' }}</el-button></template></el-table-column>
    </el-table>
  </el-dialog>
</template>
<style scoped>
.milestone-preview{display:grid;gap:10px;padding:12px;margin-bottom:16px;border-radius:6px;background:var(--tf-surface-soft);color:var(--el-text-color-secondary);font-size:13px}
.milestone-preview strong{color:var(--el-text-color-primary);font-weight:500}
.label-color-editor{display:flex;align-items:center;gap:12px;min-width:0;width:100%}
.label-color-editor .el-input{width:130px;flex-shrink:0}
.label-preview{display:inline-flex;align-items:center;gap:7px;min-width:0;overflow-wrap:anywhere}
.label-preview i{width:12px;height:12px;border-radius:3px;flex-shrink:0;border:1px solid var(--tf-border)}
</style>

