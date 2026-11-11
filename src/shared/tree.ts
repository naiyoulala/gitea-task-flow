import type { Issue, IssueFilter, Milestone, Project, TreeNode } from './types'

export function filterIssues(issues: Issue[], filter: IssueFilter): Issue[] {
  const q = filter.search.trim().toLocaleLowerCase().replace(/^#/, '')
  return issues.filter(i => !i.pull_request && (filter.state === 'all' || i.state === filter.state)
    && (!filter.assignee || i.assignees?.some(a => a.login === filter.assignee))
    && (!q || `${i.number} ${i.title} ${i.body || ''}`.toLocaleLowerCase().includes(q)))
}
export function buildTree(repo: string, issues: Issue[], projects: Project[], milestones: Milestone[], filter: IssueFilter): TreeNode[] {
  const roots = new Map<number, TreeNode>()
  const groups = new Map<string, TreeNode>()
  const projectMap = new Map(projects.map(p => [p.id, p]))
  const milestoneMap = new Map(milestones.map(m => [m.id, m]))
  for (const issue of filterIssues(issues, filter).sort((a, b) => b.updated_at.localeCompare(a.updated_at) || b.number - a.number)) {
    const p = issue.project_id || 0, m = issue.milestone?.id || 0
    if (issue.milestone && !milestoneMap.has(m)) milestoneMap.set(m, issue.milestone)
    if (!roots.has(p)) roots.set(p, { key: `${repo}:p:${p}`, kind: 'project', projectId: p, label: p ? projectMap.get(p)?.title || `未知项目 #${p}` : '未分配项目', count: 0, children: [] })
    const root = roots.get(p)!, key = `${root.key}:m:${m}`
    if (!groups.has(key)) {
      const group: TreeNode = { key, kind: 'milestone', projectId: p, milestoneId: m, label: m ? milestoneMap.get(m)?.title || `未知里程碑 #${m}` : '未分配里程碑', count: 0, children: [] }
      groups.set(key, group); root.children!.push(group)
    }
    const group = groups.get(key)!
    group.children!.push({ key: `${key}:i:${issue.number}`, kind: 'issue', projectId: p, milestoneId: m, issueNumber: issue.number, label: issue.title, count: 1, state: issue.state })
    root.count++; group.count++
  }
  const result = [...roots.values()].sort((a, b) => (a.projectId === 0 ? 1 : b.projectId === 0 ? -1 : a.label.localeCompare(b.label, 'zh-CN')))
  for (const root of result) root.children!.sort((a, b) => {
    const da = milestoneMap.get(a.milestoneId!)?.due_on || '', db = milestoneMap.get(b.milestoneId!)?.due_on || ''
    return db.localeCompare(da) || b.label.localeCompare(a.label, 'zh-CN')
  })
  return result
}
