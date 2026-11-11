<script setup lang="ts">
import { computed } from 'vue'
import { marked } from 'marked'
import DOMPurify from 'dompurify'
import { ElMessage } from 'element-plus'
const props = defineProps<{ text: string; baseUrl?: string }>()
const html = computed(() => DOMPurify.sanitize(marked.parse(props.text || '', { async: false, breaks: true }), { FORBID_TAGS: ['style', 'form', 'input', 'button', 'iframe'], FORBID_ATTR: ['style'] }))
async function click(event: MouseEvent): Promise<void> {
  const anchor = (event.target as HTMLElement).closest('a')
  if (!anchor) return
  event.preventDefault()
  try { const result = await window.taskflow.openExternal(new URL(anchor.getAttribute('href') || '', props.baseUrl).toString()); if (!result.ok) ElMessage.error(result.error.message) } catch { ElMessage.error('链接格式无效。') }
}
</script>
<template><div class="markdown" v-html="html" @click="click"></div></template>
