import type { Issue, IssueFilter, Milestone, Project, TreeNode, Workspace } from './types'
import { calendarDate, localDay, matchesDeadline } from './dates'
import { matchesIssueText } from './issueSearch'

function compareDueDates(a: TreeNode, b: TreeNode): number {
  if (!a.dueDate) return b.dueDate ? 1 : 0
  return b.dueDate ? a.dueDate.localeCompare(b.dueDate) : -1
}

// Keep API order, then unknown projects in encounter order, with unassigned last.
export function projectOrder(projects: Project[], issues: Issue[]): (a: number, b: number) => number {
  const ids = [...new Set([...projects.map(project => project.id), ...issues.map(issue => issue.project_id || 0)])]
  const order = new Map(ids.map((id, index) => [id, index]))
  order.set(0, ids.length + 1)
  return (a, b) => (order.get(a) ?? ids.length) - (order.get(b) ?? ids.length)
}

export interface ProjectOption { key: string; repo: string; projectId: number; title: string }
export function projectOptions(workspaces: Workspace[]): ProjectOption[] {
  return workspaces.flatMap(({ context, snapshot }) => {
    const titles = new Map(snapshot.projects.map(project => [project.id, project.title]))
    const ids = [...new Set(snapshot.issues.filter(issue => !issue.pull_request).map(issue => issue.project_id || 0))]
    return ids.sort(projectOrder(snapshot.projects, snapshot.issues)).map(projectId => {
      const title = projectId ? titles.get(projectId) || `未知项目 #${projectId}` : '未分配项目'
      return { key: `${context.repo}:p:${projectId}`, repo: context.repo, projectId,
        title: workspaces.length > 1 ? `${snapshot.repository.name}-${title}` : title }
    })
  })
}

type SearchFields = (issue: Issue) => string[]
export function dashboardGroups(tree: TreeNode[]) {
  const projects = tree.flatMap(node => node.kind === 'repository' ? node.children || [] : [node])
  const groups = projects.flatMap(project => (project.children || []).map(milestone => ({ project, milestone })))
  const issues = groups.flatMap(({ milestone }) => milestone.children || [])
  return { projects, groups, issues, openCount: issues.filter(node => node.state === 'open').length }
}
export function filterIssues(issues: Issue[], filter: IssueFilter, today = localDay(new Date()), searchFields?: SearchFields): Issue[] {
  const q = filter.search.trim().toLowerCase()
  const numberQuery = /^#\d+$/.test(q) ? q.slice(1) : q
  const matches = (text: string) => matchesIssueText(text, q, filter.searchMode)
  return issues.filter(i => !i.pull_request && (filter.state === 'all' || i.state === filter.state ||
    (filter.state === 'open' && i.state === 'closed' && filter.closedMilestones?.[i.project_id || 0]?.includes(i.milestone?.id || 0)))
    && (!filter.projectIds?.length || filter.projectIds.includes(i.project_id || 0))
    && (!filter.milestoneIds?.length || filter.milestoneIds.includes(i.milestone?.id || 0))
    && (!filter.labelIds?.length || (filter.labelIds.includes(0) && !i.labels?.length) || i.labels?.some(label => filter.labelIds!.includes(label.id)))
    && (!filter.assignees.length || i.assignees?.some(a => filter.assignees.includes(a.login)))
    && (!filter.deadline || matchesDeadline(i.due_date, i.state, filter.deadline, today))
    && (filter.issueNumber !== undefined ? i.number === filter.issueNumber
      : !q || matchesIssueText(String(i.number), numberQuery, filter.searchMode) || matches(i.title) || matches(i.body || '')
      || i.assets?.some(asset => matches(asset.name)) || searchFields?.(i).some(matches)))
}
export function buildTree(repo: string, issues: Issue[], projects: Project[], milestones: Milestone[], filter: IssueFilter, today?: string, searchFields?: SearchFields): TreeNode[] {
  const roots = new Map<number, TreeNode>()
  const groups = new Map<string, TreeNode>()
  const projectMap = new Map(projects.map(p => [p.id, p]))
  const milestoneMap = new Map(milestones.map(m => [m.id, m]))
  for (const issue of filterIssues(issues, filter, today, searchFields).sort((a, b) => b.updated_at.localeCompare(a.updated_at) || b.number - a.number)) {
    const p = issue.project_id || 0, m = issue.milestone?.id || 0
    if (issue.milestone && !milestoneMap.has(m)) milestoneMap.set(m, issue.milestone)
    if (!roots.has(p)) roots.set(p, { key: `${repo}:p:${p}`, kind: 'project', projectId: p, label: p ? projectMap.get(p)?.title || `未知项目 #${p}` : '未分配项目', count: 0, children: [] })
    const root = roots.get(p)!, key = `${root.key}:m:${m}`
    if (!groups.has(key)) {
      const group: TreeNode = { key, kind: 'milestone', projectId: p, milestoneId: m, label: m ? milestoneMap.get(m)?.title || `未知里程碑 #${m}` : '未分配里程碑', dueDate: calendarDate(milestoneMap.get(m)?.due_on) || calendarDate(milestoneMap.get(m)?.title), count: 0, children: [] }
      groups.set(key, group); root.children!.push(group)
    }
    const group = groups.get(key)!
    group.children!.push({ key: `${key}:i:${issue.number}`, kind: 'issue', projectId: p, milestoneId: m, issueNumber: issue.number, issueId: issue.id, label: issue.title, count: 1, state: issue.state, dueDate: calendarDate(issue.due_date), assignees: issue.assignees || [], labels: issue.labels || [] })
    root.count++; group.count++
  }
  const compareProjects = projectOrder(projects, issues)
  const result = [...roots.values()].sort((a, b) => compareProjects(a.projectId!, b.projectId!))
  for (const root of result) root.children!.sort((a, b) => compareDueDates(a, b) || a.label.localeCompare(b.label, 'zh-CN'))
  for (const group of groups.values()) {
    group.children!.sort((a, b) => {
      if (!a.dueDate && !b.dueDate) return b.issueNumber! - a.issueNumber!
      return compareDueDates(a, b)
    })
  }
  return result
}
