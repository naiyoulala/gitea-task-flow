<script setup lang="ts">
import type { Attachment } from '../../../shared/types'
defineProps<{ assets: Attachment[]; removed: Attachment[]; disabled: boolean }>()
const emit = defineEmits<{ toggle: [Attachment] }>()
</script>
<template>
  <ul v-if="assets.length" class="attachment-edit-list" aria-label="编辑附件">
    <li v-for="asset in assets" :key="asset.id">
      <span :class="{ removed: removed.some(item => item.id === asset.id) }">{{ asset.name }}</span>
      <el-button v-if="removed.some(item => item.id === asset.id)" link type="primary" :disabled="disabled" :aria-label="'撤销删除 ' + asset.name" @click="emit('toggle', asset)">撤销删除</el-button>
      <el-button v-else link type="danger" :disabled="disabled" :aria-label="'删除附件 ' + asset.name" @click="emit('toggle', asset)">删除</el-button>
    </li>
  </ul>
</template>
<style scoped>
.attachment-edit-list { list-style: none; margin: 6px 0; padding: 0; }
.attachment-edit-list li { display: flex; align-items: center; gap: 10px; font-size: 13px; }
.attachment-edit-list span { overflow-wrap: anywhere; }
.removed { text-decoration: line-through; color: var(--el-text-color-secondary); }
</style>
