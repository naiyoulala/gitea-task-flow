<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import type { Comment, Context } from '../../../shared/types'
import { plain, unwrap, useWorkspace } from '../store'
import MarkdownEditor from './MarkdownEditor.vue'
import AttachmentButton from './AttachmentButton.vue'
import { useCommentImages } from '../useCommentImages'

const props = defineProps<{ comment: Comment; number: number; disabled: boolean }>()
const emit = defineEmits<{ dirty: [boolean]; busy: [boolean]; editing: [boolean] }>()
const store = useWorkspace()
const editing = ref(false), saving = ref(false), original = ref(''), draft = ref('')
const input = ref<InstanceType<typeof MarkdownEditor>>()
const attachments = useCommentImages(input, saving)
watch(saving, value => emit('busy', value), { flush: 'sync' })
const dirty = computed(() => editing.value && draft.value !== original.value)
watch(dirty, value => emit('dirty', value), { flush: 'sync' })
watch(editing, value => emit('editing', value), { flush: 'sync' })
onBeforeUnmount(() => {
  if (dirty.value) emit('dirty', false)
  if (editing.value) emit('editing', false)
  if (saving.value) emit('busy', false)
})

function edit(): void {
  original.value = draft.value = props.comment.body
  editing.value = true
}
async function close(done: () => void): Promise<void> {
  if (saving.value) return
  if (dirty.value) {
    try { await ElMessageBox.confirm('放弃对这条评论的修改？', '未保存的评论', { confirmButtonText: '放弃修改', cancelButtonText: '继续编辑' }) }
    catch { return }
  }
  done()
}
function current(context: Context, number: number): boolean {
  return store.context?.generation === context.generation && store.context.repo === context.repo && store.issue?.number === number
}
async function submit(deleting: boolean): Promise<void> {
  if (!store.context || !store.canWrite || props.disabled || saving.value || (!deleting && !draft.value.trim())) return
  const context = plain(store.context), number = props.number, id = props.comment.id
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
      store.comments = store.comments.filter(comment => comment.id !== id)
      const issue = store.issue!
      store.acceptIssue({ ...issue, comments: Math.max(0, issue.comments - 1) })
      ElMessage.success('评论已删除')
    } else {
      const saved = unwrap(await window.taskflow.editComment(context, number, id, previous, draft.value))
      if (!current(context, number)) return
      store.comments = store.comments.map(comment => comment.id === id ? saved : comment)
      editing.value = false
      ElMessage.success('评论已更新')
    }
  } catch (error) { ElMessage.error((error as Error).message) }
  finally { saving.value = false }
}
</script>
<template>
  <div class="comment-actions">
    <el-button link type="primary" size="small" aria-label="编辑评论" :disabled="disabled" @click="edit">编辑</el-button>
    <el-button link type="danger" size="small" aria-label="删除评论" :disabled="disabled" @click="submit(true)">删除</el-button>
  </div>
  <el-dialog v-if="editing" v-model="editing" title="编辑评论" width="620px" align-center append-to-body :before-close="close" :close-on-click-modal="false">
    <MarkdownEditor ref="input" v-model="draft" label="评论内容" placeholder="输入评论内容…" :disabled="saving" @files="attachments.upload"/>
    <div class="attachment-toolbar"><AttachmentButton :disabled="saving || !input?.ready" :loading="attachments.uploading.value" @files="attachments.upload"/></div>
    <template #footer>
      <el-button :disabled="saving" @click="close(() => editing = false)">取消</el-button>
      <el-button type="primary" :loading="saving" :disabled="!dirty || !draft.trim()" @click="submit(false)">保存评论</el-button>
    </template>
  </el-dialog>
</template>
<style scoped>
.comment-actions { margin-left: auto; display: flex; align-items: center; }
</style>
