import { nextTick, ref, type Ref } from 'vue'
import { ElMessage } from 'element-plus'
import { attachmentMarkdown } from '../../shared/attachments'
import { readAttachment, validateFiles } from './attachmentFiles'
import { plain, unwrap, useWorkspace } from './store'

export function useCommentImages(draft: Ref<string>, mutating: Ref<boolean>) {
  const store = useWorkspace(), uploading = ref(false)
  async function paste(event: ClipboardEvent): Promise<void> {
    const files = Array.from(event.clipboardData?.files || [])
    if (!files.length) return
    event.preventDefault()
    await upload(files, event.target as HTMLTextAreaElement)
  }
  async function drop(event: DragEvent): Promise<void> {
    const files = Array.from(event.dataTransfer?.files || [])
    if (!files.length) return
    event.preventDefault()
    await upload(files, event.target as HTMLTextAreaElement)
  }
  async function upload(files: File[], textarea?: HTMLTextAreaElement): Promise<void> {
    if (!files.length || !store.context || !store.issue || !store.canWrite || store.busy || mutating.value || uploading.value) return
    try { validateFiles(files) } catch (error) { ElMessage.error((error as Error).message); return }
    const context = plain(store.context), number = store.issue.number
    let start = textarea?.selectionStart ?? draft.value.length, end = textarea?.selectionEnd ?? start
    uploading.value = true; mutating.value = true
    let uploaded = 0
    try {
      for (const file of files) {
        const input = await readAttachment(file)
        const attachment = unwrap(await window.taskflow.uploadIssueAttachment(context, number, input))
        if (store.context?.generation !== context.generation || store.context.repo !== context.repo || store.issue?.number !== number) return
        const markdown = `\n${attachmentMarkdown(attachment.name, input.mimeType, attachment.browser_download_url)}\n`
        draft.value = draft.value.slice(0, start) + markdown + draft.value.slice(end)
        start += markdown.length; end = start; uploaded++
      }
      ElMessage.success(`${uploaded} 个附件已上传，发表评论后可在讨论中查看`)
    } catch (error) { ElMessage.error((error as Error).message || '附件上传失败，评论草稿已保留。') }
    finally {
      uploading.value = false; mutating.value = false
      await nextTick()
      if (textarea?.isConnected && store.context?.generation === context.generation && store.context.repo === context.repo && store.issue?.number === number) { textarea.focus(); textarea.setSelectionRange(start, start) }
    }
  }
  return { uploading, paste, drop, upload }
}
