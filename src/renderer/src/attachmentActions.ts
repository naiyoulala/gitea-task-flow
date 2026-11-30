import { ElMessage } from 'element-plus'
import type { AttachmentTarget } from '../../shared/attachmentPreview'
import { plain } from './store'

export async function downloadIssueFile(file: AttachmentTarget) {
  try {
    const result = await window.taskflow.saveIssueAttachment(plain(file.context), file.number, file.uuid, file.name)
    if (!result.ok) ElMessage.error(result.error.message)
    else if (result.data === 'download') ElMessage.success('已开始下载附件')
    else if (result.data) ElMessage.success('附件已保存')
  } catch { ElMessage.error('无法保存附件，请重试。') }
}
