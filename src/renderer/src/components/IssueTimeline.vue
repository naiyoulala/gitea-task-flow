<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { Flag, User as UserIcon, Folder, PriceTag, Edit, CircleCheck, Refresh, Clock } from '@element-plus/icons-vue'
import type { Comment, CommentAccess, Issue, Project, TimelineEvent, User } from '../../../shared/types'
import { changeText, discussionTimeline, relativeTime, userName } from '../../../shared/timeline'
import MarkdownBody from './MarkdownBody.vue'
import CommentActions from './CommentActions.vue'

const props = defineProps<{ issue: Issue; comments: Comment[]; changes: TimelineEvent[]; projects: Project[]; warning?: string; commentAccess?: CommentAccess; disabled: boolean }>()
const emit = defineEmits<{ dirty: [boolean]; busy: [boolean]; editing: [boolean] }>()
const entries = computed(() => discussionTimeline(props.comments, props.changes))
const now = ref(Date.now())
let timer: ReturnType<typeof setInterval> | undefined
onMounted(() => { timer = setInterval(() => { now.value = Date.now() }, 60000) })
onUnmounted(() => { clearInterval(timer) })
const icons: Record<string, typeof Flag> = { milestone: Flag, assignees: UserIcon, project: Folder, project_board: Folder, label: PriceTag, change_title: Edit, close: CircleCheck, reopen: Refresh }
function date(value: string): string { return new Date(value).toLocaleString('zh-CN', { hour12: false }) }
function avatar(user?: User | null): string | undefined {
  try {
    const url = new URL(user?.avatar_url || '')
    if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) return url.href
  } catch { /* Use initials when the avatar is missing or invalid. */ }
}
</script>

<template>
  <el-alert v-if="warning" class="timeline-warning" :title="warning" type="warning" :closable="false" show-icon/>
  <ol v-if="entries.length" class="issue-timeline" aria-label="讨论与变更记录">
    <li v-for="entry in entries" :key="`${entry.kind}:${entry.record.id}`" class="timeline-entry" :class="entry.kind" :data-event-id="entry.record.id">
      <template v-if="entry.kind === 'comment'">
        <div class="comment-avatar">{{ userName(entry.record.user).slice(0, 1).toUpperCase() }}</div>
        <div class="comment-content">
          <div class="comment-meta">
            <strong>{{ userName(entry.record.user) }}</strong><time :datetime="entry.record.created_at">{{ date(entry.record.created_at) }}</time>
            <CommentActions v-if="commentAccess && (commentAccess.canWriteIssues || commentAccess.viewerId === entry.record.user?.id)" :comment="entry.record" :number="issue.number" :disabled="disabled" @dirty="emit('dirty', $event)" @busy="emit('busy', $event)" @editing="emit('editing', $event)"/>
          </div>
          <MarkdownBody :text="entry.record.body" :attachments="entry.record.assets" :base-url="issue.html_url" :issue-number="issue.number"/>
        </div>
      </template>
      <template v-else>
        <div class="timeline-icon" aria-hidden="true"><el-icon><component :is="icons[entry.record.type] || Clock"/></el-icon></div>
        <div class="change-content">
          <el-avatar :size="22" shape="square" :src="avatar(entry.record.user)">{{ userName(entry.record.user).slice(0, 1).toUpperCase() }}</el-avatar>
          <span><strong>{{ userName(entry.record.user) }}</strong><time :datetime="entry.record.created_at" :title="date(entry.record.created_at)"> 于 {{ relativeTime(entry.record.created_at, now) }} </time>{{ changeText(entry.record, projects) }}</span>
        </div>
      </template>
    </li>
  </ol>
  <p v-else-if="!warning" class="empty-description">暂无讨论与变更记录，记录第一条工作进展吧。</p>
</template>

<style scoped>
.timeline-warning { margin-bottom: 12px; }
.issue-timeline { list-style: none; margin: 0; padding: 0; }
.timeline-entry { position: relative; display: flex; gap: 10px; margin: 0; padding: 8px 0 14px; }
.timeline-entry:not(:last-child)::before { content: ''; position: absolute; left: 14px; top: 38px; bottom: -8px; width: 2px; background: var(--tf-divider); }
.timeline-icon { width: 30px; height: 30px; flex-shrink: 0; border-radius: 50%; display: grid; place-items: center; background: var(--tf-subtle); color: var(--tf-muted); font-size: 16px; }
.change-content { display: flex; align-items: flex-start; gap: 7px; padding-top: 4px; min-width: 0; font-size: 12px; line-height: 22px; color: var(--tf-secondary); overflow-wrap: anywhere; }
.change-content .el-avatar { flex-shrink: 0; background: var(--tf-accent-soft); color: var(--tf-accent-text); font-size: 11px; }
.change-content strong { color: var(--tf-text); font-weight: 600; }
.change-content time { color: var(--tf-faint); font-size: 11px; }
.comment-meta { flex-wrap: wrap; }
</style>
