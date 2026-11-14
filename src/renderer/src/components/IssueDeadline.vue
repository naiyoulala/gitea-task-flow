<script setup lang="ts">
import { computed } from 'vue'
import { issueDeadline } from '../../../shared/dates'

const props = defineProps<{ day: string; state?: string; today: string; showDate?: boolean }>()
const deadline = computed(() => issueDeadline(props.day, props.state, props.today, props.showDate))
</script>

<template>
  <time class="issue-deadline" :data-tone="deadline.tone || undefined" :datetime="day" :title="`截止时间：${day}`">{{ deadline.text }}</time>
</template>

<style scoped>
.issue-deadline { flex-shrink: 0; white-space: nowrap; font-variant-numeric: tabular-nums; }
.issue-deadline[data-tone] { font-weight: 600; color: var(--deadline-accent); }
</style>
