<script setup lang="ts">
import { computed } from 'vue'
import { issueDeadline } from '../../../shared/dates'

const props = defineProps<{ day: string; state?: string; today: string; showDate?: boolean }>()
const deadline = computed(() => issueDeadline(props.day, props.state, props.today))
</script>

<template>
  <time class="issue-deadline" :data-tone="deadline.tone || undefined" :datetime="day" :title="`截止时间：${day}`"><template v-if="showDate && deadline.tone">{{ day }} · </template><span>{{ deadline.text }}</span></time>
</template>

<style scoped>
.issue-deadline { flex-shrink: 0; white-space: nowrap; font-variant-numeric: tabular-nums; }
.issue-deadline[data-tone] > span { display: inline-block; padding: 0 5px; border-radius: 3px; font-weight: 600; line-height: 16px; }
.issue-deadline[data-tone="soon"] > span { background-color: var(--tf-deadline-soon-bg); color: var(--tf-deadline-soon-text); }
.issue-deadline[data-tone="overdue"] > span { background-color: var(--tf-deadline-overdue-bg); color: var(--tf-deadline-overdue-text); }
</style>
