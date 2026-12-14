<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import { ClickOutside as vClickOutside, ElMessage } from 'element-plus'
import { Check, Close, EditPen } from '@element-plus/icons-vue'
import type { Issue } from '../../../shared/types'
import { calendarDate } from '../../../shared/dates'
import { plain, UiError, unwrap, useWorkspace } from '../store'
import { issueForm, type MetadataField } from '../../../shared/issueForm'
import { labelStyle } from '../labelColors'
import IssueMetadataInput from './IssueMetadataInput.vue'

const props = defineProps<{ issue: Issue; projectName: string; disabled: boolean }>()
const emit = defineEmits<{ busy: [boolean] }>()
const store = useWorkspace()
const editing = ref<MetadataField>(), saving = ref<MetadataField>()
const original = ref<Issue>(), draft = ref(issueForm())
const selection = computed(() => {
  const value = editing.value && draft.value[editing.value]
  return Array.isArray(value) ? value : undefined
})
onBeforeUnmount(() => {
  if (saving.value) {
    saving.value = undefined
    emit('busy', false)
  }
})
const fields = computed(() => [
  { key: 'assignees', label: '负责人', text: props.issue.assignees?.map(u => u.full_name || u.login).join('、') || '未指派' },
  { key: 'project', label: '所属项目', text: props.projectName },
  { key: 'milestone', label: '里程碑', text: props.issue.milestone?.title || '未分配里程碑' },
  { key: 'dueDate', label: '截止时间', text: calendarDate(props.issue.due_date) || '未设置' },
  { key: 'labels', label: '标签', text: '暂无标签' }
] as const)

function edit(field: MetadataField): void {
  if (props.disabled || saving.value) return
  original.value = plain(props.issue)
  draft.value = issueForm(original.value)
  editing.value = field
}
function outside(event: MouseEvent) {
  // A single selection or date pick closes its panel before the user is done.
  if (!editing.value || selection.value || (event.target as Element).closest('.metadata-picker')) return
  void save(editing.value)
}
async function save(field: MetadataField): Promise<void> {
  if (!store.detailContext || !original.value || props.disabled || saving.value || editing.value !== field) return
  const context = plain(store.detailContext), baseline = plain(original.value), input = plain(draft.value)
  editing.value = undefined
  const previous = issueForm(baseline)[field], value = input[field]
  if (Array.isArray(value) && Array.isArray(previous)) {
    const selected = new Set<string | number>(value)
    if (selected.size === previous.length && previous.every(id => selected.has(id))) return
  } else if (value === previous) return
  saving.value = field
  emit('busy', true)
  const current = () => saving.value === field && store.detailContext?.generation === context.generation && store.detailContext.repo === context.repo && store.issue?.number === baseline.number
  try {
    const saved = unwrap(await window.taskflow.saveIssue(context, input, baseline))
    if (!current()) return
    store.acceptIssue(saved, false)
    ElMessage.success('已保存')
    await store.syncIssueChanges(context)
  } catch (error) {
    if (!current()) return
    if (error instanceof UiError && error.code === 'CONFLICT') ElMessage.warning('工作内容已被修改，请核对最新值后重新选择。')
    else if (error instanceof UiError && error.code === 'PARTIAL_SAVE') ElMessage.warning('标签保存结果待确认，请核对最新值。')
    else ElMessage.error((error as Error).message)
  } finally {
    try {
      if (current()) {
        const detail = unwrap(await window.taskflow.detail(context, baseline.number))
        if (current()) {
          store.acceptIssue(detail.issue, false)
          store.acceptComments(detail.comments)
          store.changes = detail.changes
          store.timelineWarning = detail.timelineWarning
        }
      }
    } catch { if (current()) ElMessage.warning('无法获取最新详情，请刷新后核对。') }
    saving.value = undefined
    emit('busy', false)
  }
}
</script>
<template>
  <div class="metadata-grid">
    <div v-for="field in fields" :key="field.key" :class="{ 'label-row': field.key === 'labels' }">
      <label>{{ field.label }}</label>
      <div class="metadata-control">
        <button class="metadata-value" :class="{ concealed: editing === field.key || saving === field.key }" type="button" :aria-label="`编辑${field.label}`" :disabled="disabled || !!saving" @click.capture="edit(field.key)">
          <span v-if="field.key === 'labels' && issue.labels?.length" class="metadata-labels">
            <el-tag v-for="label in issue.labels" :key="label.id" class="gitea-label" :style="labelStyle(label.color)" size="small">{{ label.name }}</el-tag>
          </span>
          <span v-else>{{ field.text }}</span>
          <el-icon v-if="!disabled" aria-hidden="true"><EditPen/></el-icon>
        </button>
        <div v-if="editing === field.key || saving === field.key" v-click-outside="outside" class="metadata-overlay"
          @keydown.esc.capture="!$event.isComposing && (editing = undefined)">
          <template v-if="editing === field.key">
            <IssueMetadataInput :field="field.key" :form="draft" :original="original" size="small" inline popper-class="metadata-picker"
              @close="selection && save(field.key)">
              <template #footer>
                <div v-if="selection" class="metadata-actions" @mousedown.prevent @keydown.esc.stop="editing = undefined">
                  <el-button size="small" text :disabled="!selection.length" @click="selection.splice(0)">清空</el-button>
                  <el-button size="small" @click="editing = undefined">取消</el-button>
                  <el-button size="small" type="primary" @click="save(field.key)">完成</el-button>
                </div>
              </template>
            </IssueMetadataInput>
            <div v-if="!selection" class="metadata-confirm">
              <el-button circle size="small" :icon="Close" title="取消" aria-label="取消" @click="editing = undefined"/>
              <el-button circle size="small" type="primary" :icon="Check" title="完成" aria-label="完成" @click="save(field.key)"/>
            </div>
          </template>
          <span v-else role="status">正在保存…</span>
        </div>
      </div>
    </div>
  </div>
</template>
<style scoped>
.metadata-grid { row-gap: 4px }
.metadata-grid > div { align-items: center }
.metadata-control { position: relative; display: flex; flex: 1; min-width: 0; min-height: 24px; align-items: center }
.metadata-value.concealed { visibility: hidden }
.metadata-overlay { position: absolute; inset-inline-start: 0; width: min(100%, 14rem); display: flex; align-items: center }
.metadata-actions { display: flex; align-items: center }
.metadata-actions .el-button:first-child { margin-right: auto }
.metadata-confirm { display: flex; gap: 4px; margin-left: 4px }
.metadata-confirm .el-button { margin-left: 0 }
.metadata-value { display: inline-flex; align-items: center; gap: 5px; min-width: 0; padding: 2px 4px; border: 0; border-radius: 4px; text-align: start; font: inherit; color: inherit; background: transparent; cursor: pointer }
.metadata-value:disabled { cursor: default }
.metadata-value:not(:disabled):is(:hover, :focus-visible) { background: var(--tf-subtle); color: var(--tf-link) }
.metadata-value .el-icon { flex-shrink: 0; opacity: .5 }
.metadata-grid :deep(.el-date-editor), .metadata-grid :deep(.el-select) { width: 100%; min-width: 0 }
@container (max-width: 490px) {
  .metadata-grid { grid-template-columns: 1fr }
}
</style>
