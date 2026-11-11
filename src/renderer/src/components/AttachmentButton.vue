<script setup lang="ts">
import { ref } from 'vue'
import { Paperclip } from '@element-plus/icons-vue'
defineProps<{ disabled?: boolean; loading?: boolean }>()
const emit = defineEmits<{ files: [File[]] }>()
const input = ref<HTMLInputElement>()
function select(event: Event): void {
  const target = event.target as HTMLInputElement
  const files = Array.from(target.files || [])
  target.value = ''
  if (files.length) emit('files', files)
}
</script>
<template>
  <span class="attachment-picker">
    <input ref="input" type="file" multiple hidden :disabled="disabled || loading" aria-label="选择附件" @change="select"/>
    <el-button size="small" :icon="Paperclip" :disabled="disabled" :loading="loading" @click="input?.click()">上传附件</el-button>
  </span>
</template>
