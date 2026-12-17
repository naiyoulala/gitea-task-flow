<script setup lang="ts">
import { computed, nextTick, reactive, ref, watch } from 'vue'
import { ElCard, ElDialog, ElMessage, ElMessageBox, type InputInstance } from 'element-plus'
import { useWorkspace, plain, unwrap, UiError } from '../store'
import type { Issue, IssueInput } from '../../../shared/types'
import { issueForm, metadataFields } from '../../../shared/issueForm'
import { weeklyMilestone } from '../../../shared/milestones'
import { weekFriday } from '../../../shared/dates'
import IssueMetadataInput from './IssueMetadataInput.vue'
import { readAttachment } from '../attachmentFiles'
import MarkdownEditor from './MarkdownEditor.vue'
import AttachmentButton from './AttachmentButton.vue'
import AttachmentEditList from './AttachmentEditList.vue'
import { useAttachmentRemoval } from '../useAttachmentRemoval'
import { withoutAttachmentLinks } from '../attachmentLinks'
import { DraftImages } from '../draftImages'
const props = defineProps<{ modelValue: boolean; today: Date; original?: Issue; field?: 'title' | 'body'; projectId?: number; milestoneId?: number }>()
const emit = defineEmits<{ 'update:modelValue': [boolean]; saved: [Issue]; dirty: [boolean]; busy: [boolean] }>()
const store = useWorkspace(), saving = ref(false), conflict = ref(false), partialSave = ref(false), preservedDraft = ref(''), baseline = ref<Issue>()
const form = reactive<IssueInput>(issueForm())
const selfLogin = computed(() => store.detailSnapshot?.assignees.find(user => user.id === store.user?.id)?.login)
function assignToMe(): void {
  const login = selfLogin.value
  if (login && !form.assignees.includes(login)) form.assignees.push(login)
}
const weeks = computed(() => ([0, 1] as const).map(offset => ({
  label: offset === 0 ? '本周' : '下周',
  friday: weekFriday(offset, props.today),
  milestoneId: weeklyMilestone(store.detailSnapshot?.milestones || [], offset, props.today)?.id
})))
function selectWeek(milestoneId?: number): void {
  if (milestoneId !== undefined) form.milestone = milestoneId
  else ElMessage.warning('找不到对应的里程碑')
}
const images = new DraftImages(), createdPending = ref(false)
const bodyInput = ref<InstanceType<typeof MarkdownEditor>>()
const titleInput = ref<InputInstance>()
const focusRequested = ref(false)
watch([focusRequested, titleInput, () => bodyInput.value?.ready], () => {
  if (!focusRequested.value || !props.modelValue) return
  if (props.field === 'body') {
    if (!bodyInput.value?.ready) return
    bodyInput.value.focus()
  } else {
    if (!titleInput.value) return
    titleInput.value.focus()
  }
  focusRequested.value = false
}, { flush: 'post' })
const pendingImages = computed(() => images.count(form.body))
const { removed, toggle } = useAttachmentRemoval()
const initial = ref(''), dirty = computed(() => createdPending.value || removed.value.length > 0 || JSON.stringify(form) !== initial.value)
function fill(issue?: Issue): void {
  removed.value = []
  baseline.value = issue ? plain(issue) : undefined
  Object.assign(form, issueForm(issue))
  if (!issue) {
    form.project = store.detailSnapshot?.projects.find(p => p.id === props.projectId && !p.is_closed)?.id || 0
    form.milestone = store.detailSnapshot?.milestones.find(m => m.id === props.milestoneId && m.state === 'open')?.id || 0
  }
  initial.value = JSON.stringify(form)
}
watch(() => props.modelValue, value => { if (value) { focusRequested.value = !!props.field; images.clear(); createdPending.value = false; fill(props.original); conflict.value = false; partialSave.value = false; preservedDraft.value = '' } else { focusRequested.value = false; images.clear(); emit('dirty', false) } })
watch(dirty, value => emit('dirty', props.modelValue && value))
async function addFiles(files: File[]): Promise<void> {
  const editor = bodyInput.value
  const insert = editor?.attachmentInserter()
  if (saving.value || !store.canEditDetail || !editor || !insert) return
  saving.value = true; emit('busy', true); emit('dirty', true)
  try {
    for (const file of files) {
      const markdown = images.add(await readAttachment(file))
      insert(markdown)
    }
    ElMessage.info('附件已加入草稿，保存时上传。')
  } catch (error) { ElMessage.error((error as Error).message) }
  finally { saving.value = false; emit('busy', false); emit('dirty', dirty.value); await nextTick(); editor.focus() }
}
async function save(): Promise<boolean> {
  if (saving.value || conflict.value || !store.detailContext || !form.title.trim() || !store.canEditDetail) return false
  saving.value = true; emit('busy', true)
  let deletingAttachments = false
  try {
    const context = plain(store.detailContext)
    if (!baseline.value && pendingImages.value) {
      // An attachment needs an existing issue. Keep its identity on any later failure.
      baseline.value = unwrap(await window.taskflow.saveIssue(context, { ...plain(form), body: images.withoutPending(form.body) }))
      await store.syncIssueChanges(context)
      createdPending.value = true
      store.acceptIssue(plain(baseline.value), false)
    }
    if (pendingImages.value && baseline.value) await images.upload(() => form.body, body => { form.body = body }, image => store.uploadAttachment(context, baseline.value!.number, image))
    const input = plain(form)
    input.body = withoutAttachmentLinks(input.body, removed.value, baseline.value?.html_url)
    const result = unwrap(await window.taskflow.saveIssue(context, input, baseline.value ? plain(baseline.value) : undefined))
    if (removed.value.length) {
      deletingAttachments = true
      if (!result.assets?.length) {
        const current = store.detailContext?.repo === context.repo && store.detailContext.generation === context.generation && store.issue?.number === result.number
        result.assets = (current ? store.issue?.assets : undefined) || baseline.value?.assets || []
      }
      form.body = input.body
      baseline.value = plain(result)
      initial.value = JSON.stringify(form)
      store.acceptIssue(plain(result), false, context)
      for (const asset of [...removed.value]) {
        unwrap(await window.taskflow.deleteAttachment(context, result.number, asset.id))
        result.assets = result.assets.filter(item => item.id !== asset.id)
        baseline.value.assets = result.assets
        store.acceptIssue(plain(result), false, context)
        toggle(asset)
      }
    }
    await store.syncIssueChanges(context)
    initial.value = JSON.stringify(form); emit('dirty', false); emit('update:modelValue', false); emit('saved', result); ElMessage.success('工作内容已保存'); return true
  } catch (error) {
    if (deletingAttachments && removed.value.length) {
      ElMessage.error(`正文已保存，${removed.value.length} 个附件尚未确认删除，可重新保存。${(error as Error).message}`)
    } else {
      partialSave.value = error instanceof UiError && error.code === 'PARTIAL_SAVE'
      conflict.value = partialSave.value || error instanceof UiError && error.code === 'CONFLICT'
      ElMessage.error((error as Error).message)
    }
    return false
  }
  finally { saving.value = false; emit('busy', false) }
}
async function close(done: () => void): Promise<void> {
  if (saving.value) return
  if (!dirty.value) { done(); return }
  try { await ElMessageBox.confirm(createdPending.value ? `工作内容 #${baseline.value?.number} 已创建，附件或正文尚未全部保存。放弃草稿不会删除已创建的工作内容或附件，是否继续保存？` : '有未保存的工作内容，是否先保存？', '未保存的修改', { confirmButtonText: '保存并关闭', cancelButtonText: '放弃修改', distinguishCancelAndClose: true }); if (await save()) done() }
  catch (action) { if (action === 'cancel') { emit('dirty', false); done() } }
}
async function reload(): Promise<void> {
  if (saving.value || !baseline.value || !store.detailContext) return
  saving.value = true; emit('busy', true)
  try {
    const latest = unwrap(await window.taskflow.detail(plain(store.detailContext), baseline.value.number)).issue
    preservedDraft.value = JSON.stringify(form, null, 2); fill(latest); conflict.value = false; partialSave.value = false
    store.acceptIssue(latest, false)
    ElMessage.info('已载入最新版本，旧草稿保留在下方，可参考合并后保存。')
  } catch (error) { ElMessage.error((error as Error).message) }
  finally { saving.value = false; emit('busy', false) }
}
async function finishEditing(): Promise<boolean> {
  let closed = false
  await close(() => { closed = true; emit('update:modelValue', false) })
  return closed
}
defineExpose({ finishEditing })
</script>
<template>
  <Teleport v-if="!field || modelValue" defer :disabled="!field" :to="field ? '#issue-edit-' + field : 'body'">
  <component :is="field ? ElCard : ElDialog" v-bind="field
    ? { class: ['inline-issue-editor', { 'inline-title-editor': field === 'title' }], shadow: 'never', role: 'region', 'aria-label': '编辑工作内容 #' + original?.number }
    : { class: 'issue-editor-dialog', alignCenter: true, modelValue, title: '新建工作内容', width: 'min(780px, 95vw)', beforeClose: close, closeOnClickModal: false }"
    @update:model-value="emit('update:modelValue', $event)">
    <p v-if="!field && Object.keys(store.workspaces).length > 1" class="muted">Git 仓库：{{ store.detailContext?.repo }}</p>
    <el-alert v-if="createdPending" :title="`工作内容 #${baseline?.number} 已创建，继续保存将补全附件和正文，不会重复新建。`" type="warning" :closable="false"/>
    <el-alert v-if="conflict" :title="partialSave ? '其他字段已保存，标签结果待核对。请加载最新版本；当前草稿已保留。' : '服务端内容发生变化，当前草稿已保留。'" type="warning" :closable="false"><el-button link type="primary" @click="reload">加载最新版本，保留旧草稿供合并</el-button></el-alert>
    <el-form label-position="top" :disabled="saving" @submit.prevent="save">
      <el-form-item v-if="field !== 'body'" :label="field ? undefined : '标题'" :required="!field"><el-input ref="titleInput" v-model="form.title" aria-label="标题" maxlength="255" show-word-limit placeholder="描述需要完成的工作" /></el-form-item>
      <div v-if="!field" class="form-grid issue-metadata-form">
        <el-form-item v-for="field in metadataFields" :key="field.key" :label="field.formLabel">
          <IssueMetadataInput :field="field.key" :form="form" :original="baseline">
            <template v-if="field.key === 'milestone'" #quickActions>
              <el-button v-for="week in weeks" :key="week.label" type="primary" link size="small"
                :disabled="form.milestone === week.milestoneId" @mousedown.prevent @click.stop="selectWeek(week.milestoneId)">{{ week.label }}</el-button>
            </template>
            <template v-else-if="field.key === 'assignees' && selfLogin" #quickActions>
              <el-button type="primary" link size="small" :disabled="form.assignees.includes(selfLogin)"
                @mousedown.prevent @click.stop="assignToMe">指派给我</el-button>
            </template>
          </IssueMetadataInput>
          <div v-if="field.key === 'dueDate'" class="deadline-actions">
            <el-button v-for="week in weeks" :key="week.label" type="primary" link size="small"
              :disabled="form.dueDate === week.friday" @click="form.dueDate = week.friday">{{ week.label }}五</el-button>
          </div>
        </el-form-item>
      </div>
      <el-form-item v-if="field !== 'title'" label="工作说明 · Markdown"><MarkdownEditor v-if="modelValue" ref="bodyInput" v-model="form.body" :base-url="baseline?.html_url" :issue-number="baseline?.number" class="issue-body-editor" label="工作说明" placeholder="目标、实施说明、验收标准…" :disabled="saving || !store.canEditDetail" @files="addFiles"/><div class="attachment-toolbar"><AttachmentButton :disabled="saving || !store.canEditDetail || !bodyInput?.ready" @files="addFiles"/><span class="image-draft-hint">{{ pendingImages ? `${pendingImages} 个附件待上传，保存时上传到 Gitea` : '支持选择、拖入或粘贴文件，保存时上传' }}</span></div></el-form-item>
      <AttachmentEditList v-if="field === 'body'" :assets="baseline?.assets || []" :removed="removed" :disabled="saving || !store.canEditDetail" @toggle="toggle"/>
      <el-collapse v-if="preservedDraft"><el-collapse-item title="冲突前的草稿（供复制和合并）" name="draft"><el-input :model-value="preservedDraft" type="textarea" :rows="8" readonly /></el-collapse-item></el-collapse>
    </el-form>
    <template #footer>
      <el-button :size="field === 'title' ? 'small' : undefined" :disabled="saving" @click="field ? emit('update:modelValue', false) : finishEditing()">取消</el-button>
      <el-button :size="field === 'title' ? 'small' : undefined" class="issue-save-button" type="primary" :loading="saving" :disabled="!form.title.trim() || conflict" @click="save">保存</el-button>
    </template>
  </component>
  </Teleport>
</template>
<style scoped>
:global(.issue-editor-dialog.el-dialog) {
  display: flex;
  flex-direction: column;
  max-height: calc(100% - 24px);
}
:global(.issue-editor-dialog > .el-dialog__body) {
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior-y: contain;
}
.image-draft-hint{font-size:12px;color:var(--el-text-color-secondary);line-height:1.6;margin-top:5px}
.inline-issue-editor { margin: 6px 0 12px; border: 0; background: transparent; }
.inline-issue-editor .issue-body-editor { --body-editor-extra-height: 2lh; }
.inline-issue-editor :deep(.el-card__body) { padding: 0; }
.inline-issue-editor :deep(.el-form-item) { margin-bottom: 6px; }
.inline-issue-editor :deep(.el-card__footer) { padding: 4px 0 0; border: 0; text-align: right; }
.inline-title-editor { flex-direction: row; align-items: center; gap: 8px; margin: 0; }
.inline-title-editor :deep(.el-card__body) { flex: 1; min-width: 0; }
.inline-title-editor :deep(.el-form-item), .inline-title-editor :deep(.el-card__footer) { margin: 0; padding: 0; }
.inline-title-editor :deep(.el-card__footer) { flex: none; }
.inline-title-editor :deep(.el-input__inner) { font-size: 21px; font-weight: 600; line-height: 1.4; }
.issue-metadata-form { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px 12px; margin-bottom: 12px }
.issue-metadata-form > .el-form-item { min-width: 0; margin-bottom: 0 }
.issue-metadata-form :deep(.el-select__prefix + .el-select__selection) { order: -1 }
.issue-metadata-form :deep(.el-select__prefix) { margin-right: 8px }
.issue-metadata-form :deep(.el-date-editor .el-input__inner) { margin-right: 124px }
.deadline-actions { position: absolute; right: 40px; display: flex; gap: 6px }
.issue-metadata-form .el-button.is-link:disabled { color: var(--el-disabled-text-color); cursor: not-allowed }
.issue-metadata-form :deep(.el-form-item__label) { margin-bottom: 2px; line-height: 18px }
</style>
