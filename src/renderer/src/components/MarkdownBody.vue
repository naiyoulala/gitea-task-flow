<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { marked } from 'marked'
import DOMPurify from 'dompurify'
import { ElMessage } from 'element-plus'
import { Paperclip } from '@element-plus/icons-vue'
import type { Attachment } from '../../../shared/types'
import { plain, useWorkspace } from '../store'
const props = defineProps<{ text: string; baseUrl?: string; issueNumber?: number; attachments?: Attachment[] }>()
const store = useWorkspace(), images = ref<Record<string, string>>({}), failed = ref<string[]>([])
const previewSrc = ref('')
const downloads = computed(() => (props.attachments || []).flatMap(asset => {
  if (!asset.browser_download_url) return []
  try {
    const url = new URL(asset.browser_download_url, props.baseUrl)
    if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) {
      return [{ id: asset.id, uuid: asset.uuid, name: asset.name || '下载附件', href: url.href }]
    }
  } catch { /* Ignore invalid attachment links returned by Gitea. */ }
  return []
}))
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
  previewSrc.value = ''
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
async function click(event: MouseEvent, assetUuid?: string): Promise<void> {
  const image = event.target
  if (image instanceof HTMLImageElement && image.naturalWidth > 0) {
    event.preventDefault()
    previewSrc.value = image.currentSrc
    return
  }
  const anchor = (event.target as HTMLElement).closest('a')
  if (!anchor) return
  event.preventDefault()
  try {
    const href = new URL(anchor.getAttribute('href') || '', props.baseUrl).href
    const uuid = assetUuid || attachmentId(href)
    if (uuid && window.taskflow.saveIssueAttachment) {
      if (!store.context || !props.issueNumber) return
      const result = await window.taskflow.saveIssueAttachment(plain(store.context), props.issueNumber, uuid)
      if (!result.ok) ElMessage.error(result.error.message)
      else if (result.data) ElMessage.success('附件已保存')
      return
    }
    const result = await window.taskflow.openExternal(href)
    if (!result.ok) ElMessage.error(result.error.message)
  } catch { ElMessage.error('无法打开链接或保存附件，请重试。') }
}
</script>
<template>
  <div class="markdown" v-html="html" @click="click"></div>
  <el-image-viewer v-if="previewSrc" :url-list="[previewSrc]" teleported hide-on-click-modal @close="previewSrc = ''" />
  <ul v-if="downloads.length" class="comment-attachments" aria-label="评论附件">
    <li v-for="file in downloads" :key="file.id">
      <a :href="file.href" target="_blank" rel="noopener noreferrer" @click="click($event, file.uuid)">
        <el-icon aria-hidden="true"><Paperclip/></el-icon>{{ file.name }}
      </a>
    </li>
  </ul>
</template>

<style scoped>
.markdown :deep(img[src]) { cursor: zoom-in; }
.comment-attachments { list-style: none; padding: 0; margin: 6px 0 0; display: grid; gap: 4px; }
.comment-attachments a { color: var(--tf-link); font-size: 13px; overflow-wrap: anywhere; }
.comment-attachments .el-icon { margin-right: 5px; vertical-align: middle; }
</style>
