import type { dashboardGroups } from '../../shared/tree'
import type { IssueChange, TreeNode } from '../../shared/types'

function inline(value: string): string {
  return value.replace(/\s+/g, ' ').trim().replace(/[\\`*_\[\]<>~|&#]/g, '\\$&')
}

export function dashboardMarkdown(layout: ReturnType<typeof dashboardGroups>, change: (node: TreeNode) => IssueChange | undefined): string {
  const { issues, openCount, projects, groups } = layout
  const lines = ['# 数据看板', '', `${issues.length} 项工作内容 · ${openCount} 未关闭 · ${issues.length - openCount} 已关闭 · ${projects.length} 个项目 · ${groups.length} 个里程碑分组`]
  for (const project of projects) {
    lines.push('', `## ${inline(project.label)}（${project.count} 项）`)
    if (project.repo) lines.push('', `仓库：${inline(project.repo)}`)
    for (const milestone of project.children || []) {
      lines.push('', `### ${inline(milestone.label)}（${milestone.count} 项）`, '')
      for (const node of milestone.children || []) {
        const details = [node.state === 'open' ? '未关闭' : '已关闭', node.assignees?.map(user => inline(user.full_name || user.login)).join('、') || '未指派']
        if (node.dueDate) details.push(`截止 ${node.dueDate}`)
        if (node.labels?.length) details.push(`标签：${node.labels.map(label => inline(label.name)).join('、')}`)
        const update = change(node)
        if (update) details.push(update.kind === 'new' ? '新增' : '有变更')
        lines.push(`- #${node.issueNumber} ${inline(node.label)}（${details.join(' · ')}）`)
      }
    }
  }
  return lines.join('\n') + '\n'
}
