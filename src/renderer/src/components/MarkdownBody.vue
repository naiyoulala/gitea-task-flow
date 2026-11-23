<script setup lang="ts">
import { computed, inject, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { useMarkdownBody } from '../useMarkdownBody'
import { ElMessage } from 'element-plus'
import { Paperclip } from '@element-plus/icons-vue'
import type { Attachment } from '../../../shared/types'
import { linkedIssueTarget, type IssueWindowTarget } from '../../../shared/issueWindow'
import { plain, useWorkspace } from '../store'
import { openLinkedIssue } from '../useDetailTabs'
import IssueLinkPreview from './IssueLinkPreview.vue'
const props = defineProps<{ text: string; baseUrl?: string; issueNumber?: number; attachments?: Attachment[]; attachmentLabel?: string }>()
const store = useWorkspace()
const openTab = inject(openLinkedIssue, undefined)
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
const { html, attachmentId } = useMarkdownBody({
  text: () => props.text, documentUrl: () => props.baseUrl, serverUrl: () => store.config?.baseUrl,
  context: () => store.detailContext, number: () => props.issueNumber
})
const linkPreview = shallowRef<{ anchor: HTMLAnchorElement; target: IssueWindowTarget }>()
const cachedIssue = computed(() => {
  const target = linkPreview.value?.target
  if (!target) return
  return store.workspaces[target.context.repo]?.snapshot.issues.find(issue => issue.number === target.number)
})
let showTimer: ReturnType<typeof setTimeout>, hideTimer: ReturnType<typeof setTimeout>
function dismissLink(): void {
  clearTimeout(showTimer)
  clearTimeout(hideTimer)
  linkPreview.value = undefined
}
function leaveLink(event?: MouseEvent | FocusEvent): void {
  if (event && !(event.target instanceof Element && event.target.closest('a'))) return
  if (event?.relatedTarget instanceof Node && linkPreview.value?.anchor.contains(event.relatedTarget)) return
  clearTimeout(showTimer)
  clearTimeout(hideTimer)
  hideTimer = setTimeout(dismissLink, 160)
}
function keepLink(): void { clearTimeout(hideTimer) }
function issueLink(anchor: HTMLAnchorElement): IssueWindowTarget | undefined {
  const raw = anchor.getAttribute('href')
  if (!raw || !store.config || !store.detailContext) return
  return linkedIssueTarget(raw, store.config.baseUrl, store.config.selectedRepositories || [store.detailContext.repo],
    store.detailContext.generation, props.baseUrl)
}
function enterLink(event: MouseEvent | FocusEvent): void {
  const anchor = event.target instanceof Element ? event.target.closest('a') : null
  if (!anchor) return
  clearTimeout(hideTimer)
  if (linkPreview.value?.anchor === anchor) return
  dismissLink()
  const target = issueLink(anchor)
  if (target) showTimer = setTimeout(() => { linkPreview.value = { anchor, target } }, 220)
}
watch([html, () => props.baseUrl, () => props.issueNumber, () => store.detailContext], dismissLink, { flush: 'sync' })
watch([() => props.text, () => props.issueNumber, () => store.detailContext], () => { previewSrc.value = '' })
onBeforeUnmount(dismissLink)
async function click(event: MouseEvent, assetUuid?: string): Promise<void> {
  const image = event.target
  const anchor = image instanceof Element ? image.closest('a') : null
  if (anchor && !assetUuid) {
    const target = issueLink(anchor)
    if (target) {
      event.preventDefault()
      dismissLink()
      if (openTab) { openTab(target); return }
      try {
        const result = await window.taskflow.openIssueWindow(target.context, target.number)
        if (!result.ok) ElMessage.error(result.error.message)
      } catch { ElMessage.error('无法打开独立窗口，请重试。') }
      return
    }
  }
  if (image instanceof HTMLImageElement && image.naturalWidth > 0) {
    event.preventDefault()
    previewSrc.value = image.currentSrc
    return
  }
  if (!anchor) return
  event.preventDefault()
  try {
    const href = new URL(anchor.getAttribute('href') || '', props.baseUrl).href
    const uuid = assetUuid || attachmentId(href)
    if (uuid) {
      if (!store.detailContext || !props.issueNumber) return
      const name = downloads.value.find(file => file.uuid === uuid)?.name || store.issue?.assets?.find(file => file.uuid === uuid)?.name || anchor.textContent?.trim() || '附件'
      const result = await window.taskflow.saveIssueAttachment(plain(store.detailContext), props.issueNumber, uuid, name)
      if (!result.ok) ElMessage.error(result.error.message)
      else if (result.data === 'download') ElMessage.success('已开始下载附件')
      else if (result.data) ElMessage.success('附件已保存')
      return
    }
    const result = await window.taskflow.openExternal(href)
    if (!result.ok) ElMessage.error(result.error.message)
  } catch { ElMessage.error('无法打开链接或保存附件，请重试。') }
}
</script>
<template>
  <div class="markdown" v-html="html" @click="click" @mouseover="enterLink" @mouseout="leaveLink"
    @focusin="enterLink" @focusout="leaveLink" @keydown.esc="dismissLink"></div>
  <IssueLinkPreview v-if="linkPreview" v-bind="linkPreview" :cached="cachedIssue"
    @enter="keepLink" @leave="leaveLink()" />
  <el-image-viewer v-if="previewSrc" :url-list="[previewSrc]" teleported hide-on-click-modal @close="previewSrc = ''" />
  <ul v-if="downloads.length" class="comment-attachments" :aria-label="attachmentLabel || '评论附件'">
    <li v-for="file in downloads" :key="file.id">
      <a :href="file.href" @click.prevent="click($event, file.uuid)">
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
