<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { marked } from 'marked'
import DOMPurify from 'dompurify'
import { ElMessage } from 'element-plus'
import { plain, useWorkspace } from '../store'
const props = defineProps<{ text: string; baseUrl?: string; issueNumber?: number }>()
const store = useWorkspace(), images = ref<Record<string, string>>({}), failed = ref<string[]>([])
const sanitized = computed(() => DOMPurify.sanitize(marked.parse(props.text || '', { async: false, breaks: true }), { FORBID_TAGS: ['style', 'form', 'input', 'button', 'iframe'], FORBID_ATTR: ['style'] }))
function attachmentId(src: string): string | undefined {
  if (!store.config || !props.issueNumber) return
  try {
    const url = new URL(src, props.baseUrl), base = new URL(`${store.config.baseUrl.replace(/\/$/, '')}/attachments/`)
    if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) return
    const uuid = url.pathname.slice(base.pathname.length)
    if (/^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i.test(uuid)) return uuid
  } catch { /* Invalid URLs remain subject to Markdown sanitization. */ }
}
const html = computed(() => {
  const body = new DOMParser().parseFromString(sanitized.value, 'text/html').body
  for (const image of body.querySelectorAll('img')) {
    const raw = image.getAttribute('src') || '', uuid = attachmentId(raw)
    if (uuid && images.value[uuid]) image.setAttribute('src', images.value[uuid])
    else if (uuid && !failed.value.includes(uuid)) { image.removeAttribute('src'); image.title = '正在加载图片…' }
    else {
      try { image.setAttribute('src', new URL(raw, props.baseUrl).href) } catch { image.removeAttribute('src') }
      if (uuid) image.title = '图片加载失败，可在 Gitea 中查看'
    }
  }
  return body.innerHTML
})
let revision = 0
onBeforeUnmount(() => { revision++ })
watch([sanitized, () => props.issueNumber, () => store.context?.generation, () => store.context?.repo], async () => {
  const token = ++revision
  images.value = {}; failed.value = []
  if (!store.context || !props.issueNumber) return
  const context = plain(store.context), number = props.issueNumber
  const body = new DOMParser().parseFromString(sanitized.value, 'text/html').body
  const ids = new Set(Array.from(body.querySelectorAll('img')).map(image => attachmentId(image.getAttribute('src') || '')).filter((id): id is string => !!id))
  for (const uuid of ids) {
    try {
      const result = await window.taskflow.issueImage(context, number, uuid)
      if (token !== revision) return
      if (result.ok) images.value[uuid] = result.data
      else failed.value.push(uuid)
    } catch { if (token !== revision) return; failed.value.push(uuid) }
  }
}, { immediate: true })
async function click(event: MouseEvent): Promise<void> {
  const anchor = (event.target as HTMLElement).closest('a')
  if (!anchor) return
  event.preventDefault()
  try { const result = await window.taskflow.openExternal(new URL(anchor.getAttribute('href') || '', props.baseUrl).toString()); if (!result.ok) ElMessage.error(result.error.message) } catch { ElMessage.error('链接格式无效。') }
}
</script>
<template><div class="markdown" v-html="html" @click="click"></div></template>
