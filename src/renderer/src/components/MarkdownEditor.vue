<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Editor, defaultValueCtx, editorViewCtx, editorViewOptionsCtx, rootCtx, serializerCtx } from '@milkdown/kit/core'
import { commonmark } from '@milkdown/kit/preset/commonmark'
import { gfm } from '@milkdown/kit/preset/gfm'
import { clipboard } from '@milkdown/kit/plugin/clipboard'
import { history } from '@milkdown/kit/plugin/history'
import { TextSelection } from '@milkdown/kit/prose/state'
import type { EditorView } from '@milkdown/kit/prose/view'
import { insert, replaceAll } from '@milkdown/kit/utils'
import '@milkdown/kit/prose/view/style/prosemirror.css'
import MarkdownBody from './MarkdownBody.vue'

const props = defineProps<{ modelValue: string; label: string; placeholder: string; disabled?: boolean; baseUrl?: string; issueNumber?: number }>()
const emit = defineEmits<{ 'update:modelValue': [string]; files: [File[]] }>()
const host = ref<HTMLDivElement>(), ready = ref(false)
const source = ref<HTMLTextAreaElement>()
const modes = ['可视化编辑', '源码', '预览'] as const
const mode = ref<typeof modes[number]>('可视化编辑')
let editor: Editor | undefined
let markdown = ''
let replacing = false

function syncModel(value: string): void {
  if (mode.value !== '可视化编辑' || !ready.value || value === markdown) return
  markdown = value
  replacing = true
  try { editor?.action(replaceAll(value, true)) } finally { replacing = false }
}
watch([() => props.modelValue, mode], ([value]) => syncModel(value))
watch(() => props.disabled, () => {
  if (ready.value) editor?.action(ctx => ctx.get(editorViewCtx).setProps({ editable: () => !props.disabled }))
})

onMounted(async () => {
  const root = host.value!
  markdown = props.modelValue
  const instance = Editor.make().config(ctx => {
    ctx.set(rootCtx, root)
    ctx.set(defaultValueCtx, markdown)
    ctx.set(editorViewOptionsCtx, {
      attributes: { class: 'markdown', 'aria-label': props.label, 'aria-multiline': 'true', 'aria-placeholder': props.placeholder },
      editable: () => !props.disabled,
      // Private Gitea images are loaded by the detail view. Keep their names visible while editing.
      nodeViews: {
        image(node) {
          const dom = document.createElement('span')
          dom.className = 'editor-image'
          dom.setAttribute('role', 'img')
          const label = node.attrs.alt || '图片'
          dom.textContent = label
          dom.setAttribute('aria-label', label)
          dom.title = node.attrs.title || label
          return { dom }
        }
      },
      dispatchTransaction(this: EditorView, transaction) {
        const previous = this.state.doc
        this.updateState(this.state.apply(transaction))
        if (!ready.value || mode.value !== '可视化编辑' || replacing || previous.eq(this.state.doc)) return
        // Publish synchronously so an immediate save includes the last keystroke.
        const doc = this.state.doc
        markdown = doc.childCount === 1 && doc.firstChild?.type.name === 'paragraph' && !doc.firstChild.content.size
          ? '' : ctx.get(serializerCtx)(doc).replace(/\n$/, '')
        emit('update:modelValue', markdown)
      }
    })
  }).use(commonmark).use(gfm).use(clipboard).use(history)
  editor = instance
  await instance.create()
  if (editor !== instance) { await instance.destroy(); return }
  ready.value = true
  syncModel(props.modelValue)
})
onBeforeUnmount(() => {
  if (ready.value) void editor?.destroy()
  ready.value = false
  editor = undefined
})

function focus(): void {
  if (props.disabled) return
  if (mode.value === '源码') source.value?.focus()
  else if (mode.value === '可视化编辑' && ready.value) editor?.action(ctx => ctx.get(editorViewCtx).focus())
}
function attachmentInserter() {
  if (mode.value === '预览') return
  if (mode.value === '源码') {
    const input = source.value
    if (!input) return
    let start = input.selectionStart, end = input.selectionEnd
    return (value: string) => {
      if (!input.isConnected) return
      input.setRangeText(value, start, end, 'end')
      start = end = input.selectionEnd
      emit('update:modelValue', input.value)
    }
  }
  if (!ready.value || !editor) return
  return editor.action(ctx => {
    const view = ctx.get(editorViewCtx)
    // File reads and uploads temporarily disable editing. Preserve the original selection.
    let selection = view.state.selection
    const range = view.dom.ownerDocument.getSelection()
    if (range?.anchorNode && range.focusNode && view.dom.contains(range.anchorNode) && view.dom.contains(range.focusNode)) {
      const anchor = view.posAtDOM(range.anchorNode, range.anchorOffset)
      const head = view.posAtDOM(range.focusNode, range.focusOffset)
      selection = TextSelection.between(view.state.doc.resolve(anchor), view.state.doc.resolve(head))
    }
    return (value: string) => {
      if (view.isDestroyed) return
      view.dispatch(view.state.tr.setSelection(selection))
      insert(value)(ctx)
      selection = view.state.selection
    }
  })
}
function receiveFiles(event: ClipboardEvent | DragEvent): void {
  const data = 'clipboardData' in event ? event.clipboardData : event.dataTransfer
  if (!data?.files.length) return
  event.preventDefault()
  event.stopPropagation()
  if (ready.value && !props.disabled) emit('files', Array.from(data.files))
}
defineExpose({ attachmentInserter, focus, ready: computed(() => ready.value && mode.value !== '预览') })
</script>
<template>
  <div class="md-editor" :class="{ 'is-disabled': disabled }">
    <div class="md-modes" role="group" :aria-label="label + '显示模式'">
      <button v-for="item in modes" :key="item" type="button" :disabled="disabled || !ready" :aria-pressed="mode === item" @click="mode = item">{{ item }}</button>
    </div>
    <div v-show="mode === '可视化编辑'" ref="host" class="md-content" @paste.capture="receiveFiles" @drop.capture="receiveFiles" @dragover.prevent @click.capture="($event.target as Element).closest('a') && $event.preventDefault()"></div>
    <textarea v-if="mode === '源码'" ref="source" class="md-source" :value="modelValue" :aria-label="label + ' Markdown 源码'" :placeholder="placeholder" :disabled="disabled"
      @input="emit('update:modelValue', ($event.target as HTMLTextAreaElement).value)" @paste.capture="receiveFiles" @drop.capture="receiveFiles" @dragover.prevent></textarea>
    <div v-if="mode === '预览'" class="md-preview" role="region" :aria-label="label + '预览'">
      <MarkdownBody v-if="modelValue.trim()" :text="modelValue" :base-url="baseUrl" :issue-number="issueNumber"/>
      <span v-else class="muted">暂无内容</span>
    </div>
  </div>
</template>
<style scoped>
.md-editor { width:100%; min-width:0; border:1px solid var(--tf-border); border-radius:7px; background:var(--tf-surface); overflow:hidden }
.md-editor:focus-within { border-color:var(--el-color-primary) }
.is-disabled { opacity:.7 }
.md-modes { display:flex; align-items:center; gap:3px; padding:3px 6px; border-bottom:1px solid var(--tf-divider); background:var(--tf-surface-soft) }
.md-modes button { padding:2px 8px; border:0; border-radius:4px; background:transparent; color:var(--tf-secondary); font:inherit; font-size:12px; line-height:20px; cursor:pointer }
.md-modes button:is(:hover, [aria-pressed="true"]) { background:var(--tf-accent-soft); color:var(--tf-link) }
.md-modes button[aria-pressed="true"] { font-weight:600 }
.md-modes button:focus-visible { outline:2px solid var(--el-color-primary); outline-offset:-2px }
.md-source { display:block; width:100%; resize:vertical; border:0; background:var(--tf-surface); color:var(--tf-text); font-family:Consolas, monospace }
.md-content :deep(.ProseMirror), .md-source, .md-preview { min-height:var(--md-min-height, 3.8em); max-height:var(--md-max-height, 9em); overflow:auto; padding:7px 12px; outline:none }
.md-source, .md-preview { font-size:14px; line-height:1.65 }
.comment-editor .md-editor { --md-min-height:calc(4lh + 14px); --md-max-height:12em }
.issue-body-editor :deep(.ProseMirror), .issue-body-editor .md-source, .issue-body-editor .md-preview {
  --body-editor-height: clamp(7em, min(calc(var(--app-viewport-height, 100dvh) * 0.33), calc(var(--app-viewport-height, 100dvh) - 544px)), 25em);
  height: calc(var(--body-editor-height) + var(--body-editor-extra-height, 0px));
  min-height: 0;
  max-height: none;
  overscroll-behavior-y: contain;
}
.md-content :deep(.ProseMirror:has(> p:only-child > br:only-child)::before) { content:attr(aria-placeholder); float:left; height:0; color:var(--tf-faint); pointer-events:none }
.md-content :deep(.editor-image) { display:inline-block; padding:0 6px; border-radius:4px; background:var(--tf-subtle); color:var(--tf-secondary); font-size:inherit }
.md-content :deep(li[data-checked="false"]) { list-style-type:'☐  ' }
.md-content :deep(li[data-checked="true"]) { list-style-type:'☑  ' }
</style>
