import { fromMarkdown } from 'mdast-util-from-markdown'
import type { Nodes } from 'mdast'
import type { Attachment } from '../../shared/types'

/** Gitea's editor also writes attachment paths relative to the installation root. */
export function resolveMarkdownAttachment(src: string, serverUrl?: string, documentUrl?: string) {
  if (!src || !serverUrl) return
  try {
    const root = new URL(serverUrl.replace(/\/$/, '') + '/')
    const directory = new URL('attachments/', root)
    const url = new URL(src, src.startsWith('attachments/') ? root : documentUrl || root)
    if (url.origin !== directory.origin || url.username || url.password || !url.pathname.startsWith(directory.pathname)) return
    const uuid = url.pathname.slice(directory.pathname.length)
    if (/^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i.test(uuid)) return { uuid, href: url.href }
  } catch { /* Other Markdown URLs use normal document-relative resolution. */ }
}

function urlKey(url: string, base?: string): string | undefined {
  try {
    const target = new URL(url, base)
    return target.origin + target.pathname
  } catch { return undefined }
}

/** Use source offsets so removing an attachment never reformats the rest of the draft. */
export function attachmentLinks(text: string, assets: Attachment[], base?: string) {
  const matches: { asset: Attachment; start: number; end: number }[] = []
  if (!assets.length || !text) return matches
  const tree = fromMarkdown(text)
  const byUrl = new Map(assets.map(asset => [urlKey(asset.browser_download_url, base), asset]))
  byUrl.delete(undefined)
  const definitions = new Map<string, string>()
  function visit(node: Nodes, action: (node: Nodes) => void) {
    action(node)
    if ('children' in node) for (const child of node.children) visit(child, action)
  }
  visit(tree, node => {
    if (node.type === 'definition' && !definitions.has(node.identifier)) definitions.set(node.identifier, node.url)
  })
  visit(tree, node => {
    if (!['link', 'image', 'definition', 'linkReference', 'imageReference'].includes(node.type)) return
    const url = 'url' in node ? node.url : 'identifier' in node ? definitions.get(node.identifier) : undefined
    const asset = url && byUrl.get(urlKey(url, base))
    const start = node.position?.start.offset, end = node.position?.end.offset
    if (asset && start !== undefined && end !== undefined) {
      matches.push({ asset, start, end })
    }
  })
  return matches
}

export function withoutAttachmentLinks(text: string, assets: Attachment[], base?: string): string {
  let result = '', offset = 0
  for (const match of attachmentLinks(text, assets, base)) {
    if (match.start < offset) continue
    result += text.slice(offset, match.start)
    offset = match.end
  }
  return result + text.slice(offset)
}
