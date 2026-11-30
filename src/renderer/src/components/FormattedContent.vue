<script setup lang="ts">
import { ref, watch } from 'vue'
import { highlightCode, isDiagram, renderDiagram } from '../codeRendering'
import { useTheme } from '../theme'

const props = defineProps<{ html?: string; source?: string; language?: string }>()
const root = ref<HTMLElement>()
const { resolvedTheme } = useTheme()

watch([root, () => props.html, () => props.source, () => props.language, resolvedTheme], async (_, __, onCleanup) => {
  const container = root.value
  if (!container) return
  let active = true
  const restore: (() => void)[] = []
  onCleanup(() => { active = false; for (const undo of restore) undo() })
  const current = () => active
  for (const block of container.querySelectorAll<HTMLElement>('pre, code')) {
    if (!active) return
    if (block.matches('pre code')) continue
    const code = block.querySelector<HTMLElement>(':scope > code') || block
    const language = props.language ?? (code.className + ' ' + block.className).match(/\blang(?:uage)?-([\w+-]+)/i)?.[1].toLowerCase() ?? ''
    const source = code.textContent || ''
    if (block.tagName === 'PRE' && isDiagram(language, source)) {
      const figure = document.createElement('figure')
      figure.className = 'code-diagram'
      try {
        const url = await renderDiagram(source, resolvedTheme.value, current)
        if (!url || !active) return
        const image = document.createElement('img')
        image.alt = 'Mermaid 图表'
        image.src = url
        figure.append(image)
        block.hidden = true
      } catch {
        if (!active) return
        figure.textContent = 'Mermaid 图表语法有误，以下为源代码。'
      }
      block.before(figure)
      restore.push(() => { figure.remove(); block.hidden = false })
    } else if (source && language !== 'plaintext' && language !== 'txt' && language !== 'log') {
      try { await highlightCode(code, source, language, current) } catch { /* Keep the original text if a grammar fails. */ }
    }
  }
}, { flush: 'post' })
</script>
<template>
  <div v-if="html !== undefined" ref="root" class="markdown" v-html="html"></div>
  <div v-else ref="root" class="source-view" tabindex="0"><pre><code v-text="source"></code></pre></div>
</template>
<style>
.markdown pre, .markdown code, .source-view pre, .source-view code {
  font-family: Consolas, 'Cascadia Mono', Menlo, 'Liberation Mono', monospace;
  font-variant-ligatures: none; tab-size: 4;
}
.markdown pre, .source-view pre { font-size: 13px; line-height: 1.6; white-space: pre; }
.markdown pre code { padding: 0; background: transparent; }
.source-view pre { margin: 0; }
.code-diagram { margin: 10px 0; overflow: auto; }
.code-diagram img { display: block; max-width: 100%; height: auto; }
.markdown, .source-view {
  --code-keyword: #7134a0; --code-string: #176039; --code-number: #985010; --code-title: #165ba1; --code-comment: #596677;
}
html.dark :is(.markdown, .source-view) {
  --code-keyword: #d4a2f5; --code-string: #94d5a0; --code-number: #f4b580; --code-title: #8ac9ff; --code-comment: #a1adbc;
}
:is(.markdown, .source-view) :is(.hljs-keyword, .hljs-selector-tag, .hljs-tag, .hljs-name, .hljs-meta) { color: var(--code-keyword); }
:is(.markdown, .source-view) :is(.hljs-string, .hljs-regexp, .hljs-template-variable, .hljs-addition) { color: var(--code-string); }
:is(.markdown, .source-view) :is(.hljs-number, .hljs-literal, .hljs-symbol, .hljs-variable, .hljs-deletion) { color: var(--code-number); }
:is(.markdown, .source-view) :is(.hljs-title, .hljs-built_in, .hljs-type, .hljs-attr, .hljs-attribute, .hljs-selector-class) { color: var(--code-title); }
:is(.markdown, .source-view) :is(.hljs-comment, .hljs-quote) { color: var(--code-comment); font-style: italic; }
</style>
