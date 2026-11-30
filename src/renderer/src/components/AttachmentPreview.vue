<script setup lang="ts">
import { defineAsyncComponent, onMounted, onBeforeUnmount, ref, shallowRef } from 'vue'
import type { WorkBook } from 'xlsx'
import type { PptxRenderer } from 'pptx-browser'
import type { PDFDocumentLoadingTask, PDFDocumentProxy } from 'pdfjs-dist'
import { decodeAttachmentText, previewFormat, type AttachmentTarget } from '../../../shared/attachmentPreview'
import { downloadIssueFile } from '../attachmentActions'
import { plain, unwrap, useWorkspace } from '../store'
import { fileLanguage } from '../codeRendering'
import MarkdownBody from './MarkdownBody.vue'
import FormattedContent from './FormattedContent.vue'

declare const __PDF_ASSETS__: string

const props = defineProps<{ file: AttachmentTarget }>()
const store = useWorkspace()
const SpreadsheetPreview = defineAsyncComponent(() => import('./SpreadsheetPreview.vue'))
const loading = ref(true), error = ref(''), originalSize = ref(false)
const image = ref(''), book = shallowRef<WorkBook>(), word = ref('')
const source = ref<string>()
const language = ref('')
const pages = ref(0), page = ref(1), pageHost = ref<HTMLElement>(), drawing = ref(false)
let slides: PptxRenderer | undefined, pdf: PDFDocumentProxy | undefined, pdfTask: PDFDocumentLoadingTask | undefined
let closed = false

async function draw(number: number) {
  if (drawing.value || !pageHost.value) return
  drawing.value = true
  try {
    const canvas = document.createElement('canvas')
    if (pdf) {
      const sheet = await pdf.getPage(number)
      if (closed) return
      const base = sheet.getViewport({ scale: 1 })
      const viewport = sheet.getViewport({ scale: Math.min(2, 2048 / Math.max(base.width, base.height)) })
      canvas.width = Math.ceil(viewport.width)
      canvas.height = Math.ceil(viewport.height)
      await sheet.render({ canvas, viewport }).promise
      sheet.cleanup()
    } else if (slides) await slides.renderSlide(number - 1, canvas, 1280)
    if (!closed) { pageHost.value?.replaceChildren(canvas); page.value = number }
  } catch { if (!closed) error.value = '此页无法渲染，请下载原文件查看。' }
  finally { drawing.value = false; if (closed) slides?.destroy() }
}

async function load() {
  const { context, number, uuid } = props.file
  let content
  try { content = unwrap(await window.taskflow.previewIssueAttachment(plain(context), number, uuid)) }
  catch (reason) { if (!closed) error.value = (reason as Error).message || '附件读取失败。'; return }
  if (closed) return
  const { bytes, name } = content
  const format = previewFormat(name)
  if (format?.startsWith('image/')) {
    image.value = URL.createObjectURL(new Blob([bytes], { type: format }))
  } else if (format === 'text' || format === 'markdown' || format === 'mermaid') {
    language.value = format === 'text' ? fileLanguage(name) : format
    source.value = decodeAttachmentText(new Uint8Array(bytes))
  } else if (format === 'xlsx' || format === 'xls' || format === 'csv') {
    const { read } = await import('xlsx')
    if (closed) return
    // Select the CSV parser even when the first field looks like an HTML or XML document.
    const workbook = format === 'csv'
      ? read('sep=,\n' + decodeAttachmentText(new Uint8Array(bytes)), { type: 'string', raw: true, cellHTML: false })
      : read(bytes, { type: 'array', cellHTML: false })
    if (!workbook.SheetNames.length) throw new Error()
    book.value = workbook
  } else if (format === 'docx') {
    const { renderAsync } = await import('docx-preview')
    if (closed) return
    const container = document.implementation.createHTMLDocument().body
    await renderAsync(bytes, container, undefined, { renderAltChunks: false, ignoreFonts: true, useBase64URL: true })
    if (closed) return
    for (const link of container.querySelectorAll('a')) link.replaceWith(...link.childNodes)
    // Only the sandboxed document receives the generated markup and document styles.
    word.value = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'"><body>${container.innerHTML}</body>`
  } else if (format === 'pptx') {
    const { PptxRenderer } = await import('pptx-browser')
    if (closed) return
    slides = new PptxRenderer()
    await slides.load(bytes)
    if (closed) { slides.destroy(); return }
    pages.value = slides.slideCount
  } else if (format === 'pdf') {
    const [lib, worker] = await Promise.all([import('pdfjs-dist'), import('pdfjs-dist/build/pdf.worker.min.mjs?url')])
    if (closed) return
    lib.GlobalWorkerOptions.workerSrc = worker.default
    const assets = new URL(__PDF_ASSETS__, document.baseURI).href
    pdfTask = lib.getDocument({
      data: bytes, useWorkerFetch: false, useWasm: false, enableXfa: false,
      cMapUrl: assets + 'cmaps/', standardFontDataUrl: assets + 'standard_fonts/',
      iccUrl: assets + 'iccs/', wasmUrl: assets + 'wasm/'
    })
    pdf = await pdfTask.promise
    if (closed) return
    pages.value = pdf.numPages
  } else throw new Error()
  if (format === 'pdf' || format === 'pptx') {
    if (!pages.value) throw new Error()
    await draw(1)
  }
}
onMounted(async () => {
  try { await load() }
  catch (reason) { if (!closed) error.value = '无法解析附件，请检查文件是否已加密或损坏。' + (reason instanceof Error ? reason.message : '') }
  finally { loading.value = false }
})
onBeforeUnmount(() => {
  closed = true
  if (image.value) URL.revokeObjectURL(image.value)
  slides?.destroy()
  void pdfTask?.destroy().catch(() => {})
})
</script>
<template>
  <section class="file-preview" :aria-label="file.name">
    <div class="file-tools">
      <strong :title="file.name">{{ file.name }}</strong>
      <template v-if="pages && !error">
        <el-button size="small" :disabled="drawing || page <= 1" @click="draw(page - 1)">上一页</el-button>
        <span>{{ page }} / {{ pages }}</span>
        <el-button size="small" :disabled="drawing || page >= pages" @click="draw(page + 1)">下一页</el-button>
      </template>
      <el-button v-if="image && !error" size="small" @click="originalSize = !originalSize">{{ originalSize ? '适应窗口' : '原始尺寸' }}</el-button>
      <el-button size="small" @click="downloadIssueFile(file)">下载</el-button>
    </div>
    <p v-if="loading" role="status">正在加载附件…</p>
    <el-alert v-if="error" :title="error" type="error" :closable="false"/>
    <template v-else>
      <div v-if="source && language === 'markdown'" class="markdown-file">
        <MarkdownBody :text="source" :context="file.context" :issue-number="file.number"
          :base-url="store.config && store.config.baseUrl.replace(/\/$/, '') + '/attachments/' + file.uuid"/>
      </div>
      <FormattedContent v-else-if="source" :source="source" :language="language" :aria-label="file.name"/>
      <p v-else-if="source === ''">空文件</p>
      <div v-if="image" class="image-view"><img :class="{ original: originalSize }" :src="image" :alt="file.name" @error="error = '图片无法解码，请下载原文件查看。'"></div>
      <iframe v-if="word" sandbox="" :srcdoc="word" :title="file.name"/>
      <SpreadsheetPreview v-if="book" :book="book"/>
      <div v-show="pages" ref="pageHost" class="page-view"/>
    </template>
  </section>
</template>
<style scoped>
.file-preview { display: flex; flex: 1; flex-direction: column; min-height: 0; overflow: hidden; padding: 10px; gap: 8px; }
.file-tools { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
.file-tools strong { flex: 1; min-width: 4em; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.file-tools .el-button { margin: 0; }
.source-view { flex: 1; min-height: 0; margin: 0; overflow: auto; padding: 12px; background: var(--tf-surface); color: var(--tf-text); font: 13px/1.6 Consolas, monospace; tab-size: 4; }
.markdown-file { flex: 1; min-height: 0; overflow: auto; padding: 0 12px; }
iframe, .image-view, .page-view { flex: 1; min-height: 0; overflow: auto; border: none; }
.image-view img { display: block; max-width: 100%; max-height: 100%; object-fit: contain; margin: auto; }
.image-view img.original { max-width: none; max-height: none; }
.page-view :deep(canvas) { display: block; max-width: 100%; height: auto; margin-inline: auto; }
</style>
