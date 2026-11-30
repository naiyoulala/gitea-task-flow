<script setup lang="ts">
import { computed, inject, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { useMarkdownBody } from '../useMarkdownBody'
import { ElMessage } from 'element-plus'
import { Paperclip } from '@element-plus/icons-vue'
import type { Attachment, Context } from '../../../shared/types'
import { linkedIssueTarget, type IssueWindowTarget } from '../../../shared/issueWindow'
import { plain, useWorkspace } from '../store'
import { openAttachmentTab, openLinkedIssue } from '../useDetailTabs'
import { previewFormat } from '../../../shared/attachmentPreview'
import { downloadIssueFile } from '../attachmentActions'
import IssueLinkPreview from './IssueLinkPreview.vue'
import FormattedContent from './FormattedContent.vue'
const props = defineProps<{ text: string; baseUrl?: string; context?: Context; issueNumber?: number; attachments?: Attachment[]; attachmentLabel?: string }>()
const store = useWorkspace()
const context = computed(() => props.context ?? store.detailContext)
const openTab = inject(openLinkedIssue, undefined)
const openFile = inject(openAttachmentTab, undefined)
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
  context: () => context.value, number: () => props.issueNumber
})
function fileTarget(uuid: string, fallback: string) {
  if (!context.value || !props.issueNumber) return
  const sameIssue = context.value.repo === store.detailContext?.repo && context.value.generation === store.detailContext.generation && props.issueNumber === store.issue?.number
  let name = downloads.value.find(file => file.uuid === uuid)?.name
  if (!name && sameIssue) {
    name = store.issue?.assets?.find(file => file.uuid === uuid)?.name
      || store.comments.flatMap(comment => comment.assets || []).find(file => file.uuid === uuid)?.name
  }
  return { uuid, name: name || fallback, context: plain(context.value), number: props.issueNumber }
}
const bodyContent = computed(() => {
  const body = new DOMParser().parseFromString(html.value, 'text/html').body
  const linkedFiles = new Set<string>()
  for (const anchor of body.querySelectorAll('a[href]')) {
    const uuid = attachmentId(anchor.getAttribute('href') || '')
    if (!uuid || anchor.querySelector('img')) continue
    const file = fileTarget(uuid, anchor.textContent?.trim() || '附件')
    if (!file) continue
    linkedFiles.add(uuid)
    const wrap = document.createElement('span'), actions = document.createElement('span')
    wrap.className = 'attachment-link'
    actions.className = 'attachment-actions'
    anchor.replaceWith(wrap)
    wrap.append(anchor, actions)
    for (const label of openFile && previewFormat(file.name) ? ['预览', '下载'] : ['下载']) {
      const button = document.createElement('button')
      button.type = 'button'
      button.textContent = label
      actions.append(button)
    }
  }
  return { html: body.innerHTML, linkedFiles }
})
const listedDownloads = computed(() => downloads.value.filter(file => !bodyContent.value.linkedFiles.has(file.uuid)))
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
  if (!raw || !store.config || !context.value) return
  return linkedIssueTarget(raw, store.config.baseUrl, store.config.selectedRepositories || [context.value.repo],
    context.value.generation, props.baseUrl)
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
  const action = image instanceof Element ? image.closest('.attachment-actions button') : null
  const anchor = action ? action.closest('.attachment-link')?.querySelector('a') : image instanceof Element ? image.closest('a') : null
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
      const file = fileTarget(uuid, anchor.textContent?.trim() || '附件')
      if (!file) return
      if (openFile && previewFormat(file.name) && action?.textContent !== '下载') openFile(file)
      else await downloadIssueFile(file)
      return
    }
    const result = await window.taskflow.openExternal(href)
    if (!result.ok) ElMessage.error(result.error.message)
  } catch { ElMessage.error('无法打开链接或保存附件，请重试。') }
}
</script>
<template>
  <FormattedContent :html="bodyContent.html" @click="click" @mouseover="enterLink" @mouseout="leaveLink"
    @focusin="enterLink" @focusout="leaveLink" @keydown.esc="dismissLink"/>
  <IssueLinkPreview v-if="linkPreview" v-bind="linkPreview" :cached="cachedIssue"
    @enter="keepLink" @leave="leaveLink()" />
  <el-image-viewer v-if="previewSrc" :url-list="[previewSrc]" teleported hide-on-click-modal @close="previewSrc = ''" />
  <ul v-if="listedDownloads.length" class="comment-attachments" :aria-label="attachmentLabel || '评论附件'">
    <li v-for="file in listedDownloads" :key="file.id">
      <span class="attachment-link" @click="click($event, file.uuid)"><a :href="file.href">
        <el-icon aria-hidden="true"><Paperclip/></el-icon>{{ file.name }}
      </a><span class="attachment-actions"><button v-if="openFile && previewFormat(file.name)" type="button">预览</button><button type="button">下载</button></span></span>
    </li>
  </ul>
</template>

<style scoped>
.markdown :deep(img[src]) { cursor: zoom-in; }
.comment-attachments { list-style: none; padding: 0; margin: 6px 0 0; display: grid; gap: 4px; }
.comment-attachments a { color: var(--tf-link); font-size: 13px; overflow-wrap: anywhere; }
.comment-attachments .el-icon { margin-right: 5px; vertical-align: middle; }
</style>
<style>
.attachment-link { position: relative; display: inline-block; max-width: 100%; }
.attachment-actions { display: none; position: absolute; z-index: 3; bottom: 100%; left: 0; padding: 3px; gap: 2px; border: 1px solid var(--tf-divider); border-radius: 5px; background: var(--tf-surface); box-shadow: 0 2px 8px #0002; white-space: nowrap; }
.attachment-link:hover > .attachment-actions, .attachment-link:focus-within > .attachment-actions { display: inline-flex; }
.attachment-actions button { color: var(--tf-link); background: transparent; cursor: pointer; border: 0; border-radius: 3px; padding: 4px 8px; font: inherit; font-size: 13px; }
.attachment-actions button:is(:hover, :focus-visible) { background: var(--tf-hover); }
</style>
