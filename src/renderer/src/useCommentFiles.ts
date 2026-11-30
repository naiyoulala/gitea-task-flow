import { nextTick, ref, type Ref } from 'vue'
import { ElMessage } from 'element-plus'
import type { Comment, Context } from '../../shared/types'
import { readAttachment } from './attachmentFiles'
import type { DraftImages } from './draftImages'
import { plain, unwrap, useWorkspace } from './store'
import type MarkdownEditor from './components/MarkdownEditor.vue'

export function useCommentFiles(editorRef: Ref<InstanceType<typeof MarkdownEditor> | undefined>, mutating: Ref<boolean>, draftFiles: () => DraftImages) {
  const store = useWorkspace(), reading = ref(false)
  async function add(files: File[]): Promise<void> {
    const editor = editorRef.value
    const insert = editor?.attachmentInserter()
    if (!insert || !files.length || !store.detailContext || !store.issue || !store.canEditDetail || store.busy || mutating.value) return
    const context = plain(store.detailContext), number = store.issue.number
    const draft = draftFiles()
    reading.value = true; mutating.value = true
    try {
      for (const file of files) {
        const input = await readAttachment(file)
        if (editorRef.value !== editor || draftFiles() !== draft || store.detailContext?.generation !== context.generation || store.detailContext.repo !== context.repo || store.issue?.number !== number) return
        insert(draft.add(input).trim())
      }
      ElMessage.info('附件已加入草稿，提交评论时上传。')
    } catch (error) { ElMessage.error((error as Error).message) }
    finally {
      reading.value = false; mutating.value = false
      await nextTick()
      if (editorRef.value === editor) editor?.focus()
    }
  }
  return { reading, add }
}

export async function uploadCommentFiles(context: Context, number: number, original: Pick<Comment, 'id' | 'body'>, files: DraftImages, draft: Ref<string>): Promise<void> {
  const store = useWorkspace()
  await files.upload(() => draft.value, value => { draft.value = value }, async file => {
    const asset = unwrap(await window.taskflow.uploadCommentAttachment(context, number, original.id, original.body, file))
    // Keep confirmed uploads visible even if a later file or the body update fails.
    if (store.detailContext?.generation === context.generation && store.detailContext.repo === context.repo && store.issue?.number === number) {
      store.acceptComments(store.comments.map(item => item.id === original.id ? { ...item, assets: [...(item.assets || []), asset] } : item))
    }
    return asset
  })
}
