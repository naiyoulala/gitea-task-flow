import { IMAGE_MIME_TYPES } from './images'

export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024
export function attachmentMarkdown(name: string, mimeType: string, url: string): string {
  const label = name.replace(/[\[\]\\\r\n<>]/g, '_')
  return `${IMAGE_MIME_TYPES.includes(mimeType) ? '!' : ''}[${label}](<${url}>)`
}
