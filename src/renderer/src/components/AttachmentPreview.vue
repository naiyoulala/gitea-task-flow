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
import AttachmentSearch from './AttachmentSearch.vue'
import { revealTextRange, searchRenderedText, type PreviewMatch, type SearchResults } from '../previewSearch'

declare const __PDF_ASSETS__: string

const props = defineProps<{ file: AttachmentTarget; active: boolean }>()
const store = useWorkspace()
const SpreadsheetPreview = defineAsyncComponent(() => import('./SpreadsheetPreview.vue'))
const loading = ref(true), error = ref(''), originalSize = ref(false)
const image = ref(''), book = shallowRef<WorkBook>(), word = ref('')
const source = ref<string>()
const language = ref('')
const pages = ref(0), page = ref(1), pageHost = ref<HTMLElement>(), drawing = ref(false)
let slides: PptxRenderer | undefined, pdf: PDFDocumentProxy | undefined, pdfTask: PDFDocumentLoadingTask | undefined
let closed = false
const textHost = ref<HTMLElement>()
const selected = shallowRef<PreviewMatch>()
const wordBlocks: { text: string; anchor: string }[] = []
const pageText = new Map<number, string>()
let highlighted: Range | undefined, queuedPage: number | undefined

async function find(query: string, current: () => boolean): Promise<SearchResults> {
  if (book.value) {
    const { searchWorkbook } = await import('../spreadsheetSearch')
    return current() ? searchWorkbook(book.value, query, current) : []
  }
  if (textHost.value) return searchRenderedText(textHost.value, query, current)
  const needle = query.toLowerCase()
  if (word.value) return wordBlocks.filter(block => block.text.toLowerCase().includes(needle))
    .map(block => ({ kind: 'word', anchor: block.anchor }))
  const found: PreviewMatch[] = []
  for (let number = 1; number <= pages.value && current(); number++) {
    let text = pageText.get(number)
    if (text === undefined) {
      if (pdf) {
        const sheet = await pdf.getPage(number)
        if (!current()) return []
        const content = await sheet.getTextContent()
        text = content.items.map(item => 'str' in item ? item.str + (item.hasEOL ? ' ' : '') : '').join('')
      } else if (slides) text = await slides.extractText(number - 1)
      else break
      if (!current()) return []
      pageText.set(number, text)
    }
    const offset = text.toLowerCase().indexOf(needle)
    if (offset >= 0) found.push({ kind: 'page', page: number, excerpt: text.slice(Math.max(0, offset - 24), offset + query.length + 32).trim() })
  }
  return found
}

function selectMatch(match?: PreviewMatch) {
  if (highlighted) { CSS.highlights.get('attachment-match')?.delete(highlighted); highlighted = undefined }
  if (selected.value?.kind === 'diagram') selected.value.image.classList.remove('found-diagram')
  selected.value = match
  if (match?.kind === 'page') void draw(match.page)
  if (match?.kind === 'diagram') {
    match.image.classList.add('found-diagram')
    match.image.scrollIntoView({ block: 'nearest' })
  }
  if (match?.kind === 'text' && textHost.value) {
    highlighted = match.range()
    if (!CSS.highlights.has('attachment-match')) CSS.highlights.set('attachment-match', new Highlight())
    CSS.highlights.get('attachment-match')!.add(highlighted)
    revealTextRange(highlighted, textHost.value)
  }
}

async function draw(number: number) {
  if (!pageHost.value) return
  if (drawing.value) { queuedPage = number; return }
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
  finally {
    drawing.value = false
    const next = queuedPage
    queuedPage = undefined
    if (closed) slides?.destroy()
    else if (next !== undefined && next !== page.value && !error.value) void draw(next)
  }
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
    for (const paragraph of container.querySelectorAll('p')) {
      if (!paragraph.textContent?.trim()) continue
      paragraph.id = 'attachment-paragraph-' + wordBlocks.length
      wordBlocks.push({ text: paragraph.textContent, anchor: paragraph.id })
    }
    // Native fragment navigation locates paragraphs without granting access to the sandbox.
    const html = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'"><style>p:target{outline:2px solid #c38300;background:#fff1a8}</style><body>${container.innerHTML}</body>`
    word.value = URL.createObjectURL(new Blob([html], { type: 'text/html' }))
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
  selectMatch()
  if (word.value) URL.revokeObjectURL(word.value)
  if (image.value) URL.revokeObjectURL(image.value)
  slides?.destroy()
  void pdfTask?.destroy().catch(() => {})
})
</script>
<template>
  <section class="file-preview" :aria-label="file.name">
    <div class="file-tools">
      <strong :title="file.name">{{ file.name }}</strong>
      <AttachmentSearch v-if="!loading && !error && !image" :active="active" :find="find" :text-root="textHost" @select="selectMatch"/>
      <template v-if="pages && !error">
        <el-button size="small" :disabled="drawing || page <= 1" @click="draw(page - 1)">上一页</el-button>
        <span>{{ page }} / {{ pages }}</span>
        <el-button size="small" :disabled="drawing || page >= pages" @click="draw(page + 1)">下一页</el-button>
      </template>
      <el-button v-if="image && !error" size="small" @click="originalSize = !originalSize">{{ originalSize ? '适应窗口' : '原始尺寸' }}</el-button>
      <el-button size="small" @click="downloadIssueFile(file)">下载</el-button>
    </div>
    <small v-if="selected?.kind === 'page'" class="page-excerpt">第 {{ selected.page }} 页 · {{ selected.excerpt }}</small>
    <p v-if="loading" role="status">正在加载附件…</p>
    <el-alert v-if="error" :title="error" type="error" :closable="false"/>
    <template v-else>
      <div v-if="source" ref="textHost" :class="language === 'markdown' ? 'markdown-file' : 'source-file'">
        <MarkdownBody v-if="language === 'markdown'" :text="source" :context="file.context" :issue-number="file.number"
          :base-url="store.config && store.config.baseUrl.replace(/\/$/, '') + '/attachments/' + file.uuid"/>
        <FormattedContent v-else :source="source" :language="language" :aria-label="file.name"/>
      </div>
      <p v-else-if="source === ''">空文件</p>
      <div v-if="image" class="image-view"><img :class="{ original: originalSize }" :src="image" :alt="file.name" @error="error = '图片无法解码，请下载原文件查看。'"></div>
      <iframe v-if="word" sandbox="" :src="selected?.kind === 'word' ? word + '#' + selected.anchor : word" :title="file.name"/>
      <SpreadsheetPreview v-if="book" :book="book" :match="selected?.kind === 'cell' ? selected : undefined"/>
      <div v-show="pages" ref="pageHost" class="page-view"/>
    </template>
  </section>
</template>
<style scoped>
.file-preview { display: flex; flex: 1; flex-direction: column; min-height: 0; overflow: hidden; padding: 10px; gap: 8px; }
.file-tools { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
.file-tools strong { flex: 1; min-width: 4em; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.file-tools .el-button { margin: 0; }
.source-file { display: flex; flex: 1; min-height: 0; }
.page-excerpt { color: var(--tf-secondary); }
.file-preview :deep(.found-diagram) { outline: 2px solid var(--tf-link); outline-offset: -2px; }
.source-view { flex: 1; min-height: 0; margin: 0; overflow: auto; padding: 12px; background: var(--tf-surface); color: var(--tf-text); font: 13px/1.6 Consolas, monospace; tab-size: 4; }
.markdown-file { flex: 1; min-height: 0; overflow: auto; padding: 0 12px; }
iframe, .image-view, .page-view { flex: 1; min-height: 0; overflow: auto; border: none; }
.image-view img { display: block; max-width: 100%; max-height: 100%; object-fit: contain; margin: auto; }
.image-view img.original { max-width: none; max-height: none; }
.page-view :deep(canvas) { display: block; max-width: 100%; height: auto; margin-inline: auto; }
</style>
<style>
::highlight(attachment-match) { color: #271900; background-color: #ffcf63; }
</style>
