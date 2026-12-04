import { computed, ref, watch } from 'vue'
import { marked } from 'marked'
import DOMPurify from 'dompurify'
import type { Context } from '../../shared/types'
import { plain } from './store'
import { resolveMarkdownAttachment } from './attachmentLinks'

export function useMarkdownBody(options: {
  text: () => string | undefined
  documentUrl: () => string | undefined
  serverUrl: () => string | undefined
  context: () => Context | undefined
  number: () => number | undefined
}) {
  const images = ref<Record<string, string>>({}), failed = ref<string[]>([])
  const sanitized = computed(() => DOMPurify.sanitize(marked.parse(options.text() || '', { async: false, breaks: true }), { FORBID_TAGS: ['style', 'form', 'input', 'button', 'iframe'], FORBID_ATTR: ['style'] }))
  function attachment(src: string) {
    if (options.number()) return resolveMarkdownAttachment(src, options.serverUrl(), options.documentUrl())
  }
  const attachmentId = (src: string) => attachment(src)?.uuid
  const html = computed(() => {
    const body = new DOMParser().parseFromString(sanitized.value, 'text/html').body
    for (const anchor of body.querySelectorAll('a[href]')) {
      const file = attachment(anchor.getAttribute('href')!)
      if (file) anchor.setAttribute('href', file.href)
    }
    for (const image of body.querySelectorAll('img')) {
      const raw = image.getAttribute('src') || '', file = attachment(raw), uuid = file?.uuid
      if (!raw) continue
      if (uuid && images.value[uuid]) image.setAttribute('src', images.value[uuid])
      else if (uuid && !failed.value.includes(uuid)) { image.removeAttribute('src'); image.title = '正在加载图片…' }
      else {
        try { image.setAttribute('src', file?.href || new URL(raw, options.documentUrl()).href) } catch { image.removeAttribute('src') }
        if (uuid) image.title = '图片加载失败，可在 Gitea 中查看'
      }
    }
    return body.innerHTML
  })
  watch([sanitized, options.number, options.documentUrl, options.serverUrl, () => options.context()?.generation, () => options.context()?.repo], async (_, __, onCleanup) => {
    let active = true
    onCleanup(() => { active = false })
    images.value = {}; failed.value = []
    const context = options.context(), number = options.number()
    if (!context || !number) return
    const body = new DOMParser().parseFromString(sanitized.value, 'text/html').body
    const ids = new Set(Array.from(body.querySelectorAll('img')).map(image => attachmentId(image.getAttribute('src') || '')).filter((id): id is string => !!id))
    for (const uuid of ids) {
      try {
        const result = await window.taskflow.issueImage(plain(context), number, uuid)
        if (!active) return
        if (result.ok) images.value[uuid] = result.data
        else failed.value.push(uuid)
      } catch { if (!active) return; failed.value.push(uuid) }
    }
  }, { immediate: true })
  return { html, attachmentId }
}
