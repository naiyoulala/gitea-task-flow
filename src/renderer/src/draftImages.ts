import type { Attachment, ImageUpload } from '../../shared/types'
import { attachmentMarkdown } from '../../shared/attachments'

/** Attachment bytes stay in memory; only final Gitea URLs reach the body API. */
export class DraftImages {
  private images = new Map<string, { image: ImageUpload; url?: string }>()
  add(image: ImageUpload): string {
    const token = `taskflow-image:${crypto.getRandomValues(new Uint32Array(4)).join('-')}`
    const markdown = attachmentMarkdown(image.name, image.mimeType, token)
    this.images.set(token, { image })
    return `\n${markdown}\n`
  }
  count(body: string): number { return [...this.images.keys()].filter(token => body.includes(token)).length }
  withoutPending(body: string): string {
    for (const token of this.images.keys()) {
      // Milkdown may escape the label and remove angle brackets around the URL.
      const link = new RegExp(String.raw`!?\[(?:\\.|[^\]\\\n])*\]\(<?${token}>?\)`, 'g')
      body = body.replace(link, '').replaceAll(token, '')
    }
    return body
  }
  async upload(getBody: () => string, setBody: (body: string) => void, send: (image: ImageUpload) => Promise<Attachment>): Promise<void> {
    for (const [token, entry] of this.images) {
      if (!getBody().includes(token)) continue
      entry.url ||= (await send(entry.image)).browser_download_url
      setBody(getBody().replaceAll(token, entry.url))
    }
  }
  clear(): void { this.images.clear() }
}
