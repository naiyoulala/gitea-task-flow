import { nextTick, ref, type Ref } from 'vue'
import { ElMessage } from 'element-plus'
import { IMAGE_MIME_TYPES, MAX_IMAGE_BYTES } from '../../shared/images'
import { plain, unwrap, useWorkspace } from './store'

export function useCommentImages(draft: Ref<string>, mutating: Ref<boolean>) {
  const store = useWorkspace(), uploading = ref(false)
  async function paste(event: ClipboardEvent): Promise<void> {
    const files = Array.from(event.clipboardData?.items || []).filter(item => item.kind === 'file' && item.type.startsWith('image/')).map(item => item.getAsFile()).filter((file): file is File => !!file)
    if (!files.length) return
    event.preventDefault()
    if (!store.context || !store.issue || !store.canWrite || store.busy || mutating.value) return
    if (files.some(file => !IMAGE_MIME_TYPES.includes(file.type) || !file.size || file.size > MAX_IMAGE_BYTES)) {
      ElMessage.error('请粘贴不超过 10 MB 的 PNG、JPEG、GIF 或 WebP 图片。'); return
    }
    const textarea = event.target as HTMLTextAreaElement
    const context = plain(store.context), number = store.issue.number
    let start = textarea.selectionStart ?? draft.value.length, end = textarea.selectionEnd ?? start
    uploading.value = true; mutating.value = true
    let uploaded = 0
    try {
      for (const file of files) {
        const base64 = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader()
          reader.onload = () => resolve(String(reader.result).split(',')[1])
          reader.onerror = () => reject(new Error('无法读取剪贴板图片，请重新复制。'))
          reader.readAsDataURL(file)
        })
        const attachment = unwrap(await window.taskflow.uploadIssueImage(context, number, { name: file.name || 'clipboard.png', mimeType: file.type, base64 }))
        if (store.context?.generation !== context.generation || store.context.repo !== context.repo || store.issue?.number !== number) return
        const name = attachment.name.replace(/[\[\]\\\r\n]/g, '_')
        const markdown = `\n![${name}](<${attachment.browser_download_url}>)\n`
        draft.value = draft.value.slice(0, start) + markdown + draft.value.slice(end)
        start += markdown.length; end = start; uploaded++
      }
      ElMessage.success(`${uploaded} 张图片已上传，发表评论后可在讨论中查看`)
    } catch (error) { ElMessage.error((error as Error).message || '图片上传失败，评论草稿已保留。') }
    finally {
      uploading.value = false; mutating.value = false
      await nextTick()
      if (textarea.isConnected && store.issue?.number === number) { textarea.focus(); textarea.setSelectionRange(start, start) }
    }
  }
  return { uploading, paste }
}
