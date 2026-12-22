<script setup lang="ts">
import { computed, reactive } from 'vue'
import { ArrowDown } from '@element-plus/icons-vue'
import type { MetadataOption } from '../repositoryMetadataFilters'
import { labelStyle } from '../labelColors'
import { matchesText } from '../textSearch'

const props = defineProps<{ options: (MetadataOption & { searchKeys: string[] })[]; popupParent?: HTMLElement | null }>()
const emit = defineEmits<{ visibleChange: [visible: boolean] }>()
const included = defineModel<string[]>('included', { required: true })
const excluded = defineModel<string[]>('excluded', { required: true })
const selections = { included, excluded }
const groups = { included: '包含标签', excluded: '不包含标签' } as const
type Group = keyof typeof groups
const queries = reactive({ included: '', excluded: '' })
const summary = computed(() => {
  const includes = included.value.length, excludes = excluded.value.length
  return [includes && `含 ${includes}`, excludes && `排 ${excludes}`].filter(Boolean).join(' · ') || '全部标签'
})
function select(group: Group, keys: string[]): void {
  const other = selections[group === 'included' ? 'excluded' : 'included']
  other.value = other.value.filter(key => !keys.includes(key))
  selections[group].value = keys
}
</script>

<template>
  <el-popover trigger="click" placement="bottom-start" popper-class="label-filter-popup" :width="280" :persistent="false" :append-to="popupParent || undefined"
    @before-enter="emit('visibleChange', true)" @before-leave="emit('visibleChange', false)">
    <template #reference>
      <el-button class="label-filter-trigger" :aria-label="`筛选标签，${summary}`">
        {{ summary }}<el-icon aria-hidden="true"><ArrowDown/></el-icon>
      </el-button>
    </template>
    <div class="label-filter-panel">
      <div v-for="(title, group) in groups" :key="group">
        <label :for="`label-filter-${group}`">{{ title }}</label>
        <el-select :id="`label-filter-${group}`" :model-value="selections[group].value" @update:model-value="select(group, $event)"
          multiple clearable filterable collapse-tags collapse-tags-tooltip :reserve-keyword="false" :teleported="false"
          :aria-label="title" placeholder="选择标签" :filter-method="(query: string) => queries[group] = query" @visible-change="queries[group] = ''">
          <template #label="{ label, value }"><span v-if="value !== 'none'" class="gitea-label label-chip" :style="labelStyle(props.options.find(option => option.key === value)?.color)">{{ label }}</span><span v-else>{{ label }}</span></template>
          <el-option v-for="option in props.options" :key="option.key" v-show="matchesText(option.searchKeys, queries[group])" :value="option.key" :label="option.title">
            <span v-if="option.repo" class="gitea-label label-chip" :style="labelStyle(option.color)">{{ option.title }}</span><span v-else>{{ option.title }}</span>
          </el-option>
        </el-select>
      </div>
    </div>
  </el-popover>
</template>

<style scoped>
/* The closing filter can overlap the splitter after a toolbar resize. */
:global(.label-filter-popup[class*="-leave-"]) { pointer-events: none; }
.label-filter-trigger { width: 100%; justify-content: stretch; font-weight: normal; }
.label-filter-trigger :deep(> span) { width: 100%; justify-content: space-between; }
.label-filter-trigger .el-icon { color: var(--el-text-color-placeholder); }
.label-filter-panel { display: grid; gap: 12px; }
.label-filter-panel label { display: block; margin-bottom: 5px; color: var(--tf-secondary); font-size: 12px; }
</style>
