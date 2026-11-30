<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import type { Comment, Context } from '../../../shared/types'
import { userName } from '../../../shared/timeline'
import { plain, unwrap, useWorkspace } from '../store'
import MarkdownEditor from './MarkdownEditor.vue'
import MarkdownBody from './MarkdownBody.vue'
import AttachmentButton from './AttachmentButton.vue'
import AttachmentEditList from './AttachmentEditList.vue'
import { useAttachmentRemoval } from '../useAttachmentRemoval'
import { attachmentLinks, withoutAttachmentLinks } from '../attachmentLinks'
import { useCommentFiles, uploadCommentFiles } from '../useCommentFiles'
import { DraftImages } from '../draftImages'

const props = defineProps<{ comment: Comment; number: number; baseUrl?: string; manageable: boolean; disabled: boolean }>()
const emit = defineEmits<{ dirty: [boolean]; busy: [boolean]; editing: [(() => Promise<boolean>) | undefined] }>()
const store = useWorkspace()
const editing = ref(false), saving = ref(false), original = ref(''), draft = ref('')
const input = ref<InstanceType<typeof MarkdownEditor>>()
const files = new DraftImages()
const attachments = useCommentFiles(input, saving, () => files)
watch(editing, value => { if (!value) files.clear() }, { flush: 'sync' })
watch(saving, value => emit('busy', value), { flush: 'sync' })
const { removed, toggle } = useAttachmentRemoval()
const editableAssets = computed(() => {
  const files = new Map((props.comment.assets || []).map(asset => [asset.id, asset]))
  for (const { asset } of attachmentLinks(draft.value, store.issue?.assets || [], props.baseUrl)) files.set(asset.id, asset)
  for (const asset of removed.value) files.set(asset.id, asset)
  return [...files.values()]
})
const dirty = computed(() => editing.value && (draft.value !== original.value || removed.value.length > 0))
const canSave = computed(() => dirty.value && (!!draft.value.trim() || removed.value.length > 0 && !original.value.trim()))
watch(dirty, value => emit('dirty', value), { flush: 'sync' })
watch(editing, value => emit('editing', value ? finishEditing : undefined), { flush: 'sync' })
watch(() => props.manageable, allowed => { if (!allowed) editing.value = false })
watch(() => input.value?.ready, ready => { if (ready) input.value?.focus() }, { flush: 'post' })
onBeforeUnmount(() => {
  if (dirty.value) emit('dirty', false)
  if (editing.value) emit('editing', undefined)
  if (saving.value) emit('busy', false)
})

function edit(): void {
  removed.value = []
  original.value = draft.value = props.comment.body
  editing.value = true
}
async function finishEditing(): Promise<boolean> {
  if (saving.value) return false
  if (dirty.value) {
    try { await ElMessageBox.confirm('放弃对这条评论的修改？', '未保存的评论', { confirmButtonText: '放弃修改', cancelButtonText: '继续编辑' }) }
    catch { return false }
  }
  editing.value = false
  return true
}
function current(context: Context, number: number): boolean {
  return store.detailContext?.generation === context.generation && store.detailContext.repo === context.repo && store.issue?.number === number
}
async function submit(deleting: boolean): Promise<void> {
  if (!props.manageable || !store.detailContext || !store.canEditDetail || props.disabled || saving.value || (!deleting && !canSave.value)) return
  const context = plain(store.detailContext), number = props.number, id = props.comment.id
  const previous = deleting ? props.comment.body : original.value
  if (deleting) {
    try { await ElMessageBox.confirm('确定删除这条评论？删除后无法恢复。', '删除评论', { type: 'warning', confirmButtonText: '确认删除', cancelButtonText: '取消' }) }
    catch { return }
    if (!current(context, number) || props.disabled || saving.value) return
  }
  saving.value = true
  let deletingAttachments = false
  try {
    if (deleting) {
      unwrap(await window.taskflow.deleteComment(context, number, id, previous))
      await store.syncIssueChanges(context)
      if (!current(context, number)) return
      store.acceptComments(store.comments.filter(comment => comment.id !== id))
      ElMessage.success('评论已删除')
    } else {
      await uploadCommentFiles(context, number, { id, body: previous }, files, draft)
      let body = withoutAttachmentLinks(draft.value, removed.value, props.baseUrl)
      // Gitea requires text on PATCH. Keep the file name for a link-only comment.
      if (!body.trim() && draft.value.trim() && removed.value.length) body = removed.value.map(asset => asset.name).join('、')
      const saved = body === previous ? plain(props.comment) : unwrap(await window.taskflow.editComment(context, number, id, previous, body))
      if (!current(context, number)) return
      original.value = draft.value = saved.body
      const updateComment = () => store.acceptComments(store.comments.map(comment => comment.id === id ? { ...saved } : comment))
      updateComment()
      deletingAttachments = true
      for (const asset of [...removed.value]) {
        const native = saved.assets?.some(item => item.id === asset.id)
        // Older uploads were attached to the issue, then linked in the comment.
        const shared = !native && [store.issue?.body || '', ...store.comments.filter(comment => comment.id !== id).map(comment => comment.body)]
          .some(text => attachmentLinks(text, [asset], props.baseUrl).length > 0)
        if (!shared) {
          unwrap(await window.taskflow.deleteAttachment(context, number, asset.id, native ? id : undefined))
          if (!current(context, number)) return
          if (native) {
            saved.assets = saved.assets?.filter(item => item.id !== asset.id)
            updateComment()
          } else if (store.issue) {
            store.acceptIssue({ ...store.issue, assets: store.issue.assets?.filter(item => item.id !== asset.id) }, false, context)
          }
        }
        toggle(asset)
      }
      editing.value = false
      ElMessage.success('评论已更新')
    }
  } catch (error) {
    const message = (error as Error).message
    ElMessage.error(deletingAttachments ? `评论内容已保存，${removed.value.length} 个附件尚未确认删除，可重新保存。${message}` : message)
  }
  finally { saving.value = false }
}
</script>
<template>
  <div class="comment-content">
    <div class="comment-meta">
      <strong>{{ userName(comment.user) }}</strong><time :datetime="comment.created_at">{{ new Date(comment.created_at).toLocaleString('zh-CN', { hour12: false }) }}</time>
      <div v-if="manageable && !editing" class="comment-actions">
        <el-button link type="primary" size="small" aria-label="编辑评论" :disabled="disabled" @click="edit">编辑</el-button>
        <el-button link type="danger" size="small" aria-label="删除评论" :disabled="disabled" @click="submit(true)">删除</el-button>
      </div>
    </div>
    <section v-if="editing" aria-label="编辑评论" class="inline-comment-editor">
      <MarkdownEditor ref="input" v-model="draft" :base-url="baseUrl" :issue-number="number" label="评论内容" placeholder="输入评论内容…" :disabled="saving || disabled" @files="attachments.add"/>
      <AttachmentEditList :assets="editableAssets" :removed="removed" :disabled="saving || disabled" @toggle="toggle"/>
      <div class="comment-edit-controls">
        <AttachmentButton :disabled="saving || disabled || !input?.ready" :loading="attachments.reading.value" @files="attachments.add"/>
        <el-button size="small" :disabled="saving" @click="editing = false">取消</el-button>
        <el-button size="small" type="primary" :loading="saving" :disabled="disabled || !manageable || !canSave" @click="submit(false)">保存评论</el-button>
      </div>
    </section>
    <MarkdownBody v-else :text="comment.body" :attachments="comment.assets" :base-url="baseUrl" :issue-number="number"/>
  </div>
</template>
<style scoped>
.comment-actions { margin-left: auto; display: flex; align-items: center; }
.comment-meta { flex-wrap: wrap; }
.inline-comment-editor { --md-min-height: calc(4lh + 14px); --md-max-height: 16em; }
.comment-edit-controls { display: flex; align-items: center; gap: 6px; margin-top: 6px; }
.comment-edit-controls > :first-child { margin-right: auto; }
.comment-edit-controls .el-button + .el-button { margin-left: 0; }
</style>
