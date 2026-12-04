import type { Issue, IssueFilter, Milestone, Project, TreeNode, Workspace } from './types'
import { calendarDate, localDay, matchesDeadline } from './dates'
import { matchesIssueText } from './issueSearch'
import { projectGroupIds, projectTitle, projectTitles } from './issueProjects'

function compareDueDates(a: TreeNode, b: TreeNode): number {
  if (!a.dueDate) return b.dueDate ? 1 : 0
  return b.dueDate ? a.dueDate.localeCompare(b.dueDate) : -1
}

// Keep API order, then unknown projects in encounter order, with unassigned last.
export function projectOrder(projects: Project[], issues: Issue[]): (a: number, b: number) => number {
  const ids = [...new Set([...projects.map(project => project.id), ...issues.flatMap(projectGroupIds)])]
  const order = new Map(ids.map((id, index) => [id, index]))
  order.set(0, ids.length + 1)
  return (a, b) => (order.get(a) ?? ids.length) - (order.get(b) ?? ids.length)
}

export interface ProjectOption { key: string; repo: string; projectId: number; title: string }
export function projectOptions(workspaces: Workspace[]): ProjectOption[] {
  return workspaces.flatMap(({ context, snapshot }) => {
    const titles = projectTitles(snapshot.projects, snapshot.issues)
    const ids = [...new Set(snapshot.issues.filter(issue => !issue.pull_request).flatMap(projectGroupIds))]
    return ids.sort(projectOrder(snapshot.projects, snapshot.issues)).map(projectId => {
      const title = projectTitle(projectId, titles)
      return { key: `${context.repo}:p:${projectId}`, repo: context.repo, projectId,
        title: workspaces.length > 1 ? `${snapshot.repository.name}-${title}` : title }
    })
  })
}

type SearchFields = (issue: Issue) => string[]
export function uniqueIssueNodes(nodes: TreeNode[]): TreeNode[] {
  return [...new Map(nodes.map(node => [`${node.repo || ''}#${node.issueNumber}`, node])).values()]
}
export function dashboardGroups(tree: TreeNode[]) {
  const projects = tree.flatMap(node => node.kind === 'repository' ? node.children || [] : [node])
  const groups = projects.flatMap(project => (project.children || []).map(milestone => ({ project, milestone })))
  const issues = uniqueIssueNodes(groups.flatMap(({ milestone }) => milestone.children || []))
  return { projects, groups, issues, openCount: issues.filter(node => node.state === 'open').length }
}
function matchesProject(issue: Issue, projectId: number, filter: IssueFilter): boolean {
  return (!filter.projectIds?.length || filter.projectIds.includes(projectId)) &&
    (filter.state === 'all' || issue.state === filter.state ||
      (filter.state === 'open' && !!filter.closedMilestones?.[projectId]?.includes(issue.milestone?.id || 0)))
}
function hasAnyLabel(issue: Issue, ids: number[]): boolean {
  return issue.labels?.length ? issue.labels.some(label => ids.includes(label.id)) : ids.includes(0)
}
export function filterIssues(issues: Issue[], filter: IssueFilter, today = localDay(new Date()), searchFields?: SearchFields): Issue[] {
  const q = filter.search.trim().toLowerCase()
  const numberQuery = /^#\d+$/.test(q) ? q.slice(1) : q
  const matches = (text: string) => matchesIssueText(text, q, filter.searchMode)
  return issues.filter(i => !i.pull_request && projectGroupIds(i).some(id => matchesProject(i, id, filter))
    && (!filter.milestoneIds?.length || filter.milestoneIds.includes(i.milestone?.id || 0))
    && (!filter.labelIds?.length || hasAnyLabel(i, filter.labelIds))
    && (!filter.excludedLabelIds?.length || !hasAnyLabel(i, filter.excludedLabelIds))
    && (!filter.assignees.length || i.assignees?.some(a => filter.assignees.includes(a.login)))
    && (!filter.deadline || matchesDeadline(i.due_date, i.state, filter.deadline, today))
    && (filter.issueNumber !== undefined ? i.number === filter.issueNumber
      : !q || matchesIssueText(String(i.number), numberQuery, filter.searchMode) || matches(i.title) || matches(i.body || '')
      || i.assets?.some(asset => matches(asset.name)) || searchFields?.(i).some(matches)))
}
export function buildTree(repo: string, issues: Issue[], projects: Project[], milestones: Milestone[], filter: IssueFilter, today?: string, searchFields?: SearchFields): TreeNode[] {
  const roots = new Map<number, TreeNode>()
  const groups = new Map<string, TreeNode>()
  const titles = projectTitles(projects, issues)
  const milestoneMap = new Map(milestones.map(m => [m.id, m]))
  for (const issue of filterIssues(issues, filter, today, searchFields).sort((a, b) => b.updated_at.localeCompare(a.updated_at) || b.number - a.number)) {
    const m = issue.milestone?.id || 0
    if (issue.milestone && !milestoneMap.has(m)) milestoneMap.set(m, issue.milestone)
    for (const p of projectGroupIds(issue)) {
      if (!matchesProject(issue, p, filter)) continue
      if (!roots.has(p)) roots.set(p, { key: `${repo}:p:${p}`, kind: 'project', projectId: p, label: projectTitle(p, titles), count: 0, children: [] })
      const root = roots.get(p)!, key = `${root.key}:m:${m}`
      if (!groups.has(key)) {
        const group: TreeNode = { key, kind: 'milestone', projectId: p, milestoneId: m, label: m ? milestoneMap.get(m)?.title || `未知里程碑 #${m}` : '未分配里程碑', dueDate: calendarDate(milestoneMap.get(m)?.due_on) || calendarDate(milestoneMap.get(m)?.title), count: 0, children: [] }
        groups.set(key, group); root.children!.push(group)
      }
      const group = groups.get(key)!
      group.children!.push({ key: `${key}:i:${issue.number}`, kind: 'issue', projectId: p, milestoneId: m, issueNumber: issue.number, issueId: issue.id, label: issue.title, count: 1, state: issue.state, dueDate: calendarDate(issue.due_date), assignees: issue.assignees || [], labels: issue.labels || [] })
      root.count++; group.count++
    }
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
