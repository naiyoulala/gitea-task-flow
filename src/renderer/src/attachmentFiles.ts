import type { AttachmentUpload } from '../../shared/types'
import { MAX_ATTACHMENT_BYTES } from '../../shared/attachments'

export function validateFiles(files: File[]): void {
  if (files.some(file => file.size > MAX_ATTACHMENT_BYTES)) throw new Error('单个附件不能超过 10 MB。')
}
export function readAttachment(file: File): Promise<AttachmentUpload> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve({ name: file.name || 'attachment', mimeType: file.type || 'application/octet-stream', base64: String(reader.result).split(',')[1] || '' })
    reader.onerror = () => reject(new Error(`无法读取文件“${file.name}”，请重新选择。`))
    reader.readAsDataURL(file)
  })
}
