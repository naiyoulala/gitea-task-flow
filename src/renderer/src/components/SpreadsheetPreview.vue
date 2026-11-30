<script setup lang="ts">
import { computed, nextTick, onMounted, onBeforeUnmount, ref, watch } from 'vue'
import { utils, type WorkBook } from 'xlsx'
import type { SheetMatch } from '../previewSearch'
import { cellText } from '../spreadsheetSearch'

const props = defineProps<{ book: WorkBook; match?: SheetMatch }>()
const selected = ref(props.book.SheetNames[0])
const sheet = computed(() => props.book.Sheets[selected.value])
const range = computed(() => sheet.value?.['!ref'] ? utils.decode_range(sheet.value['!ref']) : undefined)
const viewport = ref<HTMLElement>()
const rowHeight = 30, columnWidth = 160
const firstRow = ref(0), firstColumn = ref(0), visibleRows = ref(1), visibleColumns = ref(1)
function measure() {
  const view = viewport.value
  if (!view) return
  firstRow.value = Math.floor(view.scrollTop / rowHeight)
  firstColumn.value = Math.floor(view.scrollLeft / columnWidth)
  visibleRows.value = Math.ceil(view.clientHeight / rowHeight) + 1
  visibleColumns.value = Math.ceil(view.clientWidth / columnWidth) + 1
}
const observer = new ResizeObserver(measure)
onMounted(() => { observer.observe(viewport.value!); measure() })
onBeforeUnmount(() => observer.disconnect())
watch(selected, () => { viewport.value?.scrollTo(0, 0); measure() })
watch(() => props.match, async match => {
  if (!match) return
  selected.value = match.sheet
  await nextTick()
  const bounds = range.value, view = viewport.value
  if (!bounds || !view || match !== props.match) return
  const top = (match.row - bounds.s.r) * rowHeight, left = (match.column - bounds.s.c) * columnWidth
  if (top < view.scrollTop || top + rowHeight > view.scrollTop + view.clientHeight) view.scrollTop = top
  if (left < view.scrollLeft || left + columnWidth > view.scrollLeft + view.clientWidth) view.scrollLeft = left
  measure()
}, { immediate: true, flush: 'post' })
const rows = computed(() => {
  const bounds = range.value
  if (!bounds) return []
  const rows: string[][] = []
  for (let r = bounds.s.r + firstRow.value; r <= Math.min(bounds.e.r, bounds.s.r + firstRow.value + visibleRows.value - 1); r++) {
    const cells: string[] = []
    for (let c = bounds.s.c + firstColumn.value; c <= Math.min(bounds.e.c, bounds.s.c + firstColumn.value + visibleColumns.value - 1); c++) {
      const cell = sheet.value[utils.encode_cell({ r, c })]
      cells.push(cellText(cell))
    }
    rows.push(cells)
  }
  return rows
})
</script>
<template>
  <div class="sheet-tabs" role="tablist" aria-label="工作表">
    <button v-for="name in book.SheetNames" :key="name" role="tab" :aria-selected="name === selected" @click="selected = name">{{ name }}</button>
  </div>
  <div ref="viewport" class="sheet-viewport" @scroll="measure">
    <div v-if="range" class="sheet-grid" :style="{ width: (range.e.c - range.s.c + 1) * columnWidth + 'px', height: (range.e.r - range.s.r + 1) * rowHeight + 'px' }">
      <table :aria-label="selected" :style="{ top: firstRow * rowHeight + 'px', left: firstColumn * columnWidth + 'px' }">
        <tbody><tr v-for="(row, r) in rows" :key="r"><td v-for="(value, c) in row" :key="c" :title="value"
          :class="{ 'found-cell': match?.sheet === selected && match.row === range.s.r + firstRow + r && match.column === range.s.c + firstColumn + c }">{{ value }}</td></tr></tbody>
      </table>
    </div><p v-else>空工作表</p>
  </div>
</template>
<style scoped>
.sheet-tabs { display: flex; gap: 4px; overflow-x: auto; flex: none; padding: 4px; }
.sheet-tabs button { font: inherit; color: inherit; background: var(--tf-surface); border: 1px solid var(--tf-divider); border-radius: 4px; padding: 4px 10px; white-space: nowrap; cursor: pointer; }
.sheet-tabs button[aria-selected=true] { color: var(--tf-link); border-color: currentColor; }
.sheet-viewport { flex: 1; overflow: auto; min-height: 0; }
.sheet-grid { position: relative; }
.found-cell { outline: 2px solid var(--tf-link); outline-offset: -2px; background: var(--tf-subtle); }
table { position: absolute; border-spacing: 0; font-size: 13px; }
td { box-sizing: border-box; min-width: 160px; max-width: 160px; height: 30px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; padding: 0 8px; border-right: 1px solid var(--tf-divider); border-bottom: 1px solid var(--tf-divider); }
</style>
