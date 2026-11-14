import { nextTick, ref, type Ref } from 'vue'
import { ElMessage } from 'element-plus'
import { attachmentMarkdown } from '../../shared/attachments'
import { readAttachment } from './attachmentFiles'
import { plain, unwrap, useWorkspace } from './store'
import type MarkdownEditor from './components/MarkdownEditor.vue'

export function useCommentImages(editorRef: Ref<InstanceType<typeof MarkdownEditor> | undefined>, mutating: Ref<boolean>) {
  const store = useWorkspace(), uploading = ref(false)
  async function upload(files: File[]): Promise<void> {
    const editor = editorRef.value
    const insert = editor?.attachmentInserter()
    if (!insert || !files.length || !store.context || !store.issue || !store.canWrite || store.busy || mutating.value || uploading.value) return
    const context = plain(store.context), number = store.issue.number
    uploading.value = true; mutating.value = true
    let uploaded = 0
    try {
      for (const file of files) {
        const input = await readAttachment(file)
        const attachment = unwrap(await window.taskflow.uploadIssueAttachment(context, number, input))
        if (store.context?.generation !== context.generation || store.context.repo !== context.repo || store.issue?.number !== number) return
        insert(attachmentMarkdown(attachment.name, input.mimeType, attachment.browser_download_url))
        uploaded++
      }
      ElMessage.success(`${uploaded} 个附件已上传，发表评论后可在讨论中查看`)
    } catch (error) { ElMessage.error((error as Error).message || '附件上传失败，评论草稿已保留。') }
    finally {
      uploading.value = false; mutating.value = false
      await nextTick()
      if (editorRef.value === editor) editor?.focus()
    }
  }
  return { uploading, upload }
}
