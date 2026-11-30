import { imageMime } from './images'
import type { Context } from './types'

export interface AttachmentTarget { context: Context; number: number; uuid: string; name: string }
export interface AttachmentContent { name: string; bytes: ArrayBuffer }
const formats = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp',
  docx: 'docx', xls: 'xls', xlsx: 'xlsx', pptx: 'pptx', pdf: 'pdf', csv: 'csv',
  md: 'markdown', markdown: 'markdown', mmd: 'mermaid', mermaid: 'mermaid'
} as const
const textExtensions = new Set([
  'txt', 'log', 'mdx', 'rst', 'tex', 'diff', 'patch',
  'js', 'jsx', 'mjs', 'cjs', 'ts', 'tsx', 'mts', 'cts', 'vue', 'svelte', 'astro',
  'html', 'htm', 'css', 'scss', 'sass', 'less', 'xml', 'svg', 'xsl',
  'c', 'h', 'cc', 'cpp', 'cxx', 'hh', 'hpp', 'hxx', 'cs', 'm', 'mm', 'swift',
  'java', 'kt', 'kts', 'scala', 'groovy', 'gradle', 'go', 'rs', 'dart', 'zig',
  'py', 'pyw', 'pyi', 'rb', 'php', 'lua', 'pl', 'pm', 'r', 'jl', 'ex', 'exs',
  'erl', 'hrl', 'hs', 'ml', 'fs', 'fsx', 'vb', 'asm', 's', 'v', 'sv', 'vhd',
  'sh', 'bash', 'zsh', 'fish', 'ps1', 'psm1', 'psd1', 'bat', 'cmd',
  'sql', 'graphql', 'gql', 'proto', 'json', 'jsonc', 'jsonl', 'yaml', 'yml',
  'toml', 'ini', 'conf', 'cfg', 'properties', 'env', 'tf', 'tfvars', 'cmake', 'mk'
])
const textFilenames = new Set(['makefile', 'gnumakefile', 'dockerfile', 'containerfile', 'jenkinsfile', 'rakefile',
  'gemfile', '.gitignore', '.gitattributes', '.dockerignore', '.editorconfig', '.npmrc', '.bashrc', '.zshrc'])

export function previewFormat(name: string) {
  const filename = name.toLowerCase()
  const extension = /\.([a-z0-9]+)$/.exec(filename)?.[1]
  if (extension && Object.hasOwn(formats, extension)) return formats[extension as keyof typeof formats]
  if ((extension && textExtensions.has(extension)) || textFilenames.has(filename) || /^(?:dockerfile|containerfile|\.env)\./.test(filename)) return 'text'
}

export function decodeAttachmentText(bytes: Uint8Array, partial = false): string {
  const decode = (encoding: string) => new TextDecoder(encoding, { fatal: true }).decode(bytes, { stream: partial })
  let value: string
  if (bytes[0] === 0xff && bytes[1] === 0xfe) value = decode('utf-16le')
  else if (bytes[0] === 0xfe && bytes[1] === 0xff) value = decode('utf-16be')
  else {
    try { value = decode('utf-8') }
    catch { value = decode('gb18030') }
  }
  if (/[\x00-\x08\x0e-\x1f\x7f]/.test(value)) throw new Error('附件含有二进制数据。')
  return value
}

export function matchesPreviewFormat(name: string, bytes: Uint8Array): boolean {
  const format = previewFormat(name)
  const starts = (...signature: number[]) => signature.every((value, index) => bytes[index] === value)
  switch (format) {
    case undefined: return false
    case 'text': case 'csv': case 'markdown': case 'mermaid':
      try {
        decodeAttachmentText(bytes.subarray(0, 8192), bytes.length > 8192)
        return true
      } catch { return false }
    case 'docx': case 'xlsx': case 'pptx': return starts(0x50, 0x4b, 3, 4)
    case 'xls': return starts(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1) || [2, 4, 8].some(version => starts(9, version))
    case 'pdf': return new TextDecoder().decode(bytes.subarray(0, 1024)).includes('%PDF-')
    case 'image/bmp': return starts(0x42, 0x4d)
    default: return imageMime(bytes) === format
  }
}
