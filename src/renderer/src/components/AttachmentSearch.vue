<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { ArrowUp, ArrowDown, Search } from '@element-plus/icons-vue'
import type { PreviewMatch, SearchResults } from '../previewSearch'

const props = defineProps<{
  active: boolean
  textRoot?: HTMLElement
  find: (query: string, current: () => boolean) => Promise<SearchResults>
}>()
const emit = defineEmits<{ select: [match?: PreviewMatch] }>()
const input = ref<HTMLInputElement>()
const query = ref(''), index = ref(0), pending = ref(false), failed = ref(false)
const results = shallowRef<SearchResults>([])
const selected = computed(() => results.value.at(index.value))
watch(selected, match => emit('select', match))

const revision = ref(0)
watch(() => props.textRoot, (root, _, cleanup) => {
  if (!root) return
  // Markdown images, diagrams and syntax tokens can finish rendering after typing.
  const observer = new MutationObserver(() => { if (query.value.trim()) revision.value++ })
  observer.observe(root, { childList: true, characterData: true, subtree: true })
  cleanup(() => observer.disconnect())
}, { immediate: true })

watch([query, revision], ([raw], _, cleanup) => {
  const term = raw.trim()
  results.value = []
  index.value = 0
  failed.value = false
  pending.value = Boolean(term)
  if (!term) return
  let live = true
  const timer = setTimeout(async () => {
    try {
      const found = await props.find(term, () => live)
      if (live) results.value = found
    } catch { if (live) failed.value = true }
    finally { if (live) pending.value = false }
  }, 160)
  cleanup(() => { live = false; clearTimeout(timer) })
})
function step(delta: number) {
  const count = results.value.length
  if (count === 1 && selected.value) emit('select', { ...selected.value })
  else if (count) index.value = (index.value + delta + count) % count
}
function navigate(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return
  event.preventDefault()
  step(event.shiftKey ? -1 : 1)
}
function focusSearch(event: KeyboardEvent) {
  if (!props.active || event.defaultPrevented || !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'f' || event.altKey || event.shiftKey) return
  if (Array.from(document.querySelectorAll('.el-overlay-dialog')).some(dialog => dialog.checkVisibility())) return
  event.preventDefault()
  input.value?.focus()
  input.value?.select()
}
onMounted(() => window.addEventListener('keydown', focusSearch))
onBeforeUnmount(() => window.removeEventListener('keydown', focusSearch))
</script>
<template>
  <div class="attachment-search" role="search" aria-label="附件内搜索">
    <label class="find-field"><el-icon><Search/></el-icon>
      <input ref="input" v-model="query" type="search" aria-label="搜索附件内容" placeholder="搜索附件内容"
        @keydown.enter="navigate" @keydown.esc.stop="!$event.isComposing && (query = '')">
    </label>
    <template v-if="query.trim()">
      <span class="find-count" aria-live="polite">{{ pending ? '搜索中…' : failed ? '搜索失败' : results.length ? (index + 1) + ' / ' + results.length : '无匹配' }}</span>
      <el-button :icon="ArrowUp" size="small" aria-label="上一个匹配" title="上一个匹配（Shift+Enter）" :disabled="results.length < 2" @click="step(-1)"/>
      <el-button :icon="ArrowDown" size="small" aria-label="下一个匹配" title="下一个匹配（Enter）" :disabled="results.length < 2" @click="step(1)"/>
    </template>
  </div>
</template>
<style scoped>
.attachment-search, .find-field { display: inline-flex; align-items: center; gap: 4px; }
.attachment-search { flex-wrap: wrap; }
.find-field { padding: 0 6px; border: 1px solid var(--tf-border); border-radius: 5px; background: var(--tf-surface); color: var(--tf-muted); }
.find-field:focus-within { border-color: var(--tf-link); }
.find-field input { width: 10em; border: 0; outline: 0; background: transparent; color: var(--tf-text); font: inherit; font-size: 12px; height: 24px; }
.find-count { color: var(--tf-secondary); font-size: 12px; white-space: nowrap; }
.attachment-search .el-button { margin: 0; padding: 4px; }
</style>
