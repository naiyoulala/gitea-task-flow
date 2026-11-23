import { IMAGE_MIME_TYPES } from './images'

export function attachmentFilename(name: string): string {
  const basename = (name || '').replace(/^[a-z]:/i, '').split(/[\\/]/).filter(Boolean).pop() || ''
  const filename = basename.replace(/[<>:"|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '')
  if (!filename) return '附件'
  return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(filename) ? `_${filename}` : filename
}

export function attachmentMarkdown(name: string, mimeType: string, url: string): string {
  const label = name.replace(/[\[\]\\\r\n<>]/g, '_')
  return `${IMAGE_MIME_TYPES.includes(mimeType) ? '!' : ''}[${label}](<${url}>)`
}
