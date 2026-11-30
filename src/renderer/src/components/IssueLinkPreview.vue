<script setup lang="ts">
import { ref, watch } from 'vue'
import type { IssueWindowTarget } from '../../../shared/issueWindow'
import type { Issue } from '../../../shared/types'
import { plain, unwrap, useWorkspace } from '../store'
import { useMarkdownBody } from '../useMarkdownBody'
import FormattedContent from './FormattedContent.vue'

const props = defineProps<{ anchor: HTMLAnchorElement; target: IssueWindowTarget; cached?: Issue }>()
const emit = defineEmits<{ enter: []; leave: [] }>()
const store = useWorkspace()
const issue = ref<Pick<Issue, 'title' | 'body' | 'html_url'>>(), error = ref('')
watch(() => [props.target, props.cached] as const, async ([target, cached], _, onCleanup) => {
  let active = true
  onCleanup(() => { active = false })
  issue.value = cached
  error.value = ''
  if (cached) return
  try {
    const data = unwrap(await window.taskflow.issuePreview(plain(target.context), target.number))
    if (active) issue.value = data
  } catch (reason) { if (active) error.value = (reason as Error).message || '无法加载工作说明。' }
}, { immediate: true })
const { html } = useMarkdownBody({
  text: () => issue.value?.body, documentUrl: () => issue.value?.html_url, serverUrl: () => store.config?.baseUrl,
  context: () => props.target.context, number: () => props.target.number
})
</script>

<template>
  <el-popover :visible="true" :virtual-ref="anchor" virtual-triggering placement="top-start" :width="360">
    <div class="issue-link-preview" @mouseenter="emit('enter')" @mouseleave="emit('leave')">
      <strong v-if="issue">#{{ target.number }} {{ issue.title }}</strong>
      <FormattedContent v-if="issue && html.trim()" inert :html="html"/>
      <span v-else>{{ error || (issue ? '暂无工作说明' : '正在加载工作内容…') }}</span>
    </div>
  </el-popover>
</template>

<style scoped>
.issue-link-preview { max-height: min(18rem, 45vh); overflow: auto; overflow-wrap: anywhere; }
.issue-link-preview strong { display: block; margin-bottom: 6px; color: var(--tf-text); }
.issue-link-preview .markdown { font-size: 13px; }
.issue-link-preview :deep(img) { max-height: min(12rem, 30vh); object-fit: contain; }
</style>
