<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { MoreFilled } from '@element-plus/icons-vue'
import { visibleToolbarItems } from '../../../shared/toolbar'

const props = defineProps<{ items: Array<{ key: string; width: number; label?: string; grow?: boolean; active: boolean }> }>()
const toolbar = ref<HTMLElement>(), overflowContent = ref<HTMLElement>()
const availableWidth = ref(0), popoverVisible = ref(false)
const openMenus = new Set<string>()
const visibleCount = computed(() => visibleToolbarItems(availableWidth.value, props.items.map(item => item.width)))
const hasOverflow = computed(() => visibleCount.value < props.items.length)
const overflowPopover = computed(() => overflowContent.value?.closest<HTMLElement>('.toolbar-overflow-popover'))
let observer: ResizeObserver | undefined
function setPopoverVisible(value: boolean): void {
  if (value || openMenus.size === 0) popoverVisible.value = value
}
function setPopupOpen(key: string, value: boolean): void {
  if (value) {
    openMenus.add(key)
    popoverVisible.value = true
  } else {
    openMenus.delete(key)
    if (!overflowContent.value?.matches(':hover') && !toolbar.value?.matches(':hover')) setPopoverVisible(false)
  }
}
watch(visibleCount, () => { openMenus.clear(); popoverVisible.value = false })
onMounted(() => {
  observer = new ResizeObserver(entries => { availableWidth.value = entries[0].contentRect.width })
  if (toolbar.value) observer.observe(toolbar.value)
})
onBeforeUnmount(() => observer?.disconnect())
</script>

<template>
  <div ref="toolbar" class="header-filters overflow-toolbar" role="search" aria-label="筛选工作内容">
    <Teleport v-for="(item, index) in items" :key="item.key" :to="overflowContent || 'body'" :disabled="index < visibleCount || !overflowContent">
      <div v-show="index < visibleCount || overflowContent" class="toolbar-item" :class="{ 'is-overflow': index >= visibleCount, 'is-growing': item.grow, 'filter-active': item.active }" :data-filter="item.key" :style="{ '--item-width': `${item.width}px`, order: index }">
        <span v-if="index >= visibleCount && item.label" class="overflow-label">{{ item.label }}</span>
        <slot :name="item.key" :popup-parent="index >= visibleCount ? overflowPopover : undefined" :set-popup-open="(value: boolean) => setPopupOpen(item.key, index >= visibleCount && value)"/>
      </div>
    </Teleport>
    <el-popover :disabled="!hasOverflow" placement="bottom-end" trigger="hover" :width="290" :show-after="80" :hide-after="200" :persistent="true" :visible="popoverVisible" popper-class="toolbar-overflow-popover" @update:visible="setPopoverVisible">
      <template #reference><el-button v-show="hasOverflow" class="toolbar-more" :class="{ 'filter-active': items.slice(visibleCount).some(item => item.active) }" :icon="MoreFilled" circle aria-label="更多筛选" title="更多筛选"/></template>
      <div ref="overflowContent" class="toolbar-overflow-content" role="group" aria-label="折叠的筛选控件"></div>
    </el-popover>
  </div>
</template>

<style scoped>
.overflow-toolbar.header-filters { gap: 6px; overflow: hidden; padding: 5px; margin-inline: -5px; }
.toolbar-item { display: flex; align-items: center; flex: 0 0 var(--item-width); width: var(--item-width); min-width: 0; }
.toolbar-item.is-growing { flex: 1 1 var(--item-width); min-width: var(--item-width); }
.toolbar-item :deep(>.el-select), .toolbar-item :deep(>.el-input), .toolbar-item :deep(>.el-date-editor) { width: 100%; min-width: 0; flex-basis: auto; }
.toolbar-item :deep(.el-checkbox) { margin-right: 0; }
.toolbar-more { order: 999; flex: 0 0 32px; margin-left: 0; }
.toolbar-overflow-content { display: flex; flex-direction: column; gap: 12px; max-height: calc(100dvh - 100px); overflow-y: auto; padding: 5px; margin: -5px; }
.toolbar-item.is-overflow { flex: none; width: 100%; min-width: 0; flex-direction: column; align-items: stretch; gap: 5px; }
.overflow-label { font-size: 12px; color: var(--tf-muted); }
.toolbar-item.is-overflow :deep(>.el-button) { align-self: flex-start; }
</style>
