<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import type { Comment, Context } from '../../../shared/types'
import { userName } from '../../../shared/timeline'
import { plain, unwrap, useWorkspace } from '../store'
import MarkdownEditor from './MarkdownEditor.vue'
import MarkdownBody from './MarkdownBody.vue'
import AttachmentButton from './AttachmentButton.vue'
import { useCommentImages } from '../useCommentImages'

const props = defineProps<{ comment: Comment; number: number; baseUrl?: string; manageable: boolean; disabled: boolean }>()
const emit = defineEmits<{ dirty: [boolean]; busy: [boolean]; editing: [(() => Promise<boolean>) | undefined] }>()
const store = useWorkspace()
const editing = ref(false), saving = ref(false), original = ref(''), draft = ref('')
const input = ref<InstanceType<typeof MarkdownEditor>>()
const attachments = useCommentImages(input, saving)
watch(saving, value => emit('busy', value), { flush: 'sync' })
const dirty = computed(() => editing.value && draft.value !== original.value)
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
  if (!props.manageable || !store.detailContext || !store.canEditDetail || props.disabled || saving.value || (!deleting && !draft.value.trim())) return
  const context = plain(store.detailContext), number = props.number, id = props.comment.id
  const previous = deleting ? props.comment.body : original.value
  if (deleting) {
    try { await ElMessageBox.confirm('确定删除这条评论？删除后无法恢复。', '删除评论', { type: 'warning', confirmButtonText: '确认删除', cancelButtonText: '取消' }) }
    catch { return }
    if (!current(context, number) || props.disabled || saving.value) return
  }
  saving.value = true
  try {
    if (deleting) {
      unwrap(await window.taskflow.deleteComment(context, number, id, previous))
      await store.syncIssueChanges(context)
      if (!current(context, number)) return
      store.acceptComments(store.comments.filter(comment => comment.id !== id))
      ElMessage.success('评论已删除')
    } else {
      const saved = unwrap(await window.taskflow.editComment(context, number, id, previous, draft.value))
      if (!current(context, number)) return
      store.acceptComments(store.comments.map(comment => comment.id === id ? saved : comment))
      editing.value = false
      ElMessage.success('评论已更新')
    }
  } catch (error) { ElMessage.error((error as Error).message) }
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
      <MarkdownEditor ref="input" v-model="draft" :base-url="baseUrl" :issue-number="number" label="评论内容" placeholder="输入评论内容…" :disabled="saving || disabled" @files="attachments.upload"/>
      <div class="comment-edit-controls">
        <AttachmentButton :disabled="saving || disabled || !input?.ready" :loading="attachments.uploading.value" @files="attachments.upload"/>
        <el-button size="small" :disabled="saving" @click="editing = false">取消</el-button>
        <el-button size="small" type="primary" :loading="saving" :disabled="disabled || !manageable || !dirty || !draft.trim()" @click="submit(false)">保存评论</el-button>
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
