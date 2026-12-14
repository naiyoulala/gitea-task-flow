<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { Label } from '../../../shared/types'
import { labelStyle } from '../labelColors'

const props = defineProps<{ labels: Label[] }>()
const row = ref<HTMLElement>(), measure = ref<HTMLElement>()
const visible = ref(props.labels.length)
const hidden = computed(() => props.labels.slice(visible.value))

function fitLabels() {
  if (!row.value || !measure.value) return
  const right = row.value.getBoundingClientRect().right
  // Try the full row first. Only a shortened row needs room for the counter.
  let count = props.labels.length
  if (count > 1 && measure.value.getBoundingClientRect().right > right) {
    const counters = measure.value.querySelectorAll('.measure-count')
    count--
    while (count > 0 && counters[count].getBoundingClientRect().right > right) count--
  }
  visible.value = count
}

const observer = new ResizeObserver(fitLabels)
onMounted(() => {
  observer.observe(row.value!)
  observer.observe(measure.value!)
})
watch(() => props.labels.map(label => label.name), fitLabels, { flush: 'post' })
onBeforeUnmount(() => observer.disconnect())
</script>

<template>
  <div ref="row" class="tree-labels">
    <span ref="measure" class="label-measure" aria-hidden="true">
      <span v-for="(label, index) in labels" :key="label.id" class="chip">{{ label.name }}<span class="measure-count">+{{ labels.length - index }}</span></span>
    </span>
    <span v-for="label in labels.slice(0, visible)" :key="label.id" class="chip tree-label gitea-label" :style="labelStyle(label.color)" :title="label.name">{{ label.name }}</span>
    <span v-if="hidden.length" class="tree-label-more" :title="hidden.map(label => label.name).join('、')">+{{ hidden.length }}</span>
  </div>
</template>

<style scoped>
.tree-labels, .label-measure { display: flex; align-items: center; gap: 4px; white-space: nowrap; }
.tree-labels { position: relative; flex: 1; min-width: 3ch; height: 100%; overflow: hidden; }
.label-measure { position: absolute; left: 0; width: max-content; visibility: hidden; }
.chip { position: relative; padding: 0 4px; border-radius: 3px; line-height: 15px; }
.measure-count { position: absolute; left: 0; }
.tree-label { overflow: hidden; text-overflow: ellipsis; }
.tree-label-more { flex: none; }
</style>
