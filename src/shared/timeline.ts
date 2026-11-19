import type { Comment, CommentAccess, Project, TimelineEvent, User } from './types'

export function canManageComment(access: CommentAccess | undefined, comment: Comment): boolean {
  return !!access && (access.canWriteIssues || access.viewerId === comment.user?.id)
}
export function userName(user?: User | null): string { return user?.full_name?.trim() || user?.login || '已删除用户' }
export function changeText(event: TimelineEvent, projects: Project[]): string {
  const project = (id: number) => projects.find(item => item.id === id)?.title || `项目 #${id}`
  switch (event.type) {
    case 'milestone': {
      const before = event.old_milestone, after = event.milestone
      if (before && after) return `将里程碑从「${before.title}」更改为「${after.title}」`
      if (after) return `添加里程碑「${after.title}」`
      return before ? `移除里程碑「${before.title}」` : '更改了里程碑'
    }
    case 'assignees': return `${event.removed_assignee ? '移除负责人' : '指派负责人'}「${event.assignee_team?.name || userName(event.assignee)}」`
    case 'project': {
      const before = event.old_project_id, after = event.project_id
      if (before && after) return `将工作内容从「${project(before)}」移至「${project(after)}」`
      if (after) return `将工作内容添加到「${project(after)}」项目`
      return before ? `将工作内容移出「${project(before)}」项目` : '更改了所属项目'
    }
    // Gitea marks additions with body "1"; removals have an empty body.
    case 'label': return `${event.body === '1' ? '添加' : !event.body || event.body === '0' ? '移除' : '更改'}标签${event.label ? `「${event.label.name}」` : ''}`
    case 'change_title': return `将标题从「${event.old_title || '空标题'}」更改为「${event.new_title || '空标题'}」`
    case 'close': return '关闭了工作内容'
    case 'reopen': return '重新打开了工作内容'
    case 'project_board': return '更改了项目看板分栏'
    case 'added_deadline': return '设置了截止日期'
    case 'modified_deadline': return '更改了截止日期'
    case 'removed_deadline': return '移除了截止日期'
    case 'lock': return '锁定了讨论'
    case 'unlock': return '解锁了讨论'
    case 'pin': return '置顶了工作内容'
    case 'unpin': return '取消置顶工作内容'
    case 'add_dependency': return '添加了依赖工作内容'
    case 'remove_dependency': return '移除了依赖工作内容'
    case 'start_tracking': return '开始记录用时'
    case 'stop_tracking': return '停止记录用时'
    case 'cancel_tracking': return '取消记录用时'
    case 'add_time_manual': return '添加了用时记录'
    case 'delete_time_manual': return '删除了用时记录'
    case 'change_time_estimate': return '更改了预计用时'
    case 'issue_ref': case 'comment_ref': case 'pull_ref': case 'commit_ref': return '引用了此工作内容'
    default: return `更新了工作内容（${event.type || '其他变更'}）`
  }
}

export function discussionTimeline(comments: Comment[], changes: TimelineEvent[]) {
  return [
    ...comments.map(comment => ({ kind: 'comment' as const, record: comment })),
    ...changes.filter(event => event.type !== 'comment').map(event => ({ kind: 'change' as const, record: event }))
  ].sort((a, b) => Date.parse(a.record.created_at) - Date.parse(b.record.created_at) || a.record.id - b.record.id)
}

export function relativeTime(value: string, now: number): string {
  const time = Date.parse(value)
  if (!Number.isFinite(time)) return '时间未知'
  const seconds = Math.max(0, (now - time) / 1000)
  if (seconds < 60) return '刚刚'
  if (seconds < 3600) return `${Math.floor(seconds / 60)} 分钟前`
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} 小时前`
  if (seconds < 604800) return `${Math.floor(seconds / 86400)} 天前`
  return new Date(time).toLocaleDateString('zh-CN')
}
