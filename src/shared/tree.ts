import type { Issue, IssueFilter, IssueState, Milestone, Project, TreeNode, Workspace } from './types'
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
export interface TreeFilter extends IssueFilter { showEmptyGroups?: boolean }

function matchesProjectState(project: Project, state: IssueState) {
  return state === 'all' || state === (project.is_closed ? 'closed' : 'open')
}

function matchesMilestoneState(milestone: Milestone, state: IssueState) {
  return state === 'all' || state === milestone.state
}

export function projectOptions(workspaces: Workspace[], emptyState?: IssueState, selected: string[] = []): ProjectOption[] {
  return workspaces.flatMap(({ context, snapshot }) => {
    const titles = projectTitles(snapshot.projects, snapshot.issues)
    const ids = new Set(snapshot.issues.filter(issue => !issue.pull_request).flatMap(projectGroupIds))
    for (const project of snapshot.projects) {
      if ((emptyState && matchesProjectState(project, emptyState)) || selected.includes(`${context.repo}:p:${project.id}`)) ids.add(project.id)
    }
    if (selected.includes(`${context.repo}:p:0`) || (emptyState && !snapshot.projects.length && !ids.size &&
      snapshot.milestones.some(m => matchesMilestoneState(m, emptyState)))) ids.add(0)
    return [...ids].sort(projectOrder(snapshot.projects, snapshot.issues)).map(projectId => {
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
    .filter(project => project.count > 0)
    .map(project => project.children?.some(group => !group.count)
      ? { ...project, children: project.children.filter(group => group.count > 0) } : project)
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
export function buildTree(repo: string, issues: Issue[], projects: Project[], milestones: Milestone[], filter: TreeFilter, today?: string, searchFields?: SearchFields): TreeNode[] {
  const roots = new Map<number, TreeNode>()
  const groups = new Map<string, TreeNode>()
  const titles = projectTitles(projects, issues)
  const milestoneMap = new Map(milestones.map(m => [m.id, m]))
  function projectNode(p: number) {
    if (!roots.has(p)) roots.set(p, { key: `${repo}:p:${p}`, kind: 'project', projectId: p, label: projectTitle(p, titles), count: 0, children: [] })
    return roots.get(p)!
  }
  function milestoneNode(p: number, m: number) {
    const root = projectNode(p), key = `${root.key}:m:${m}`
    if (!groups.has(key)) {
      const milestone = milestoneMap.get(m)
      const group: TreeNode = { key, kind: 'milestone', projectId: p, milestoneId: m,
        label: m ? milestone?.title || `未知里程碑 #${m}` : '未分配里程碑',
        dueDate: calendarDate(milestone?.due_on) || calendarDate(milestone?.title), count: 0, children: [] }
      groups.set(key, group); root.children!.push(group)
    }
    return groups.get(key)!
  }
  if (filter.showEmptyGroups && filter.issueNumber === undefined) {
    const q = filter.search.trim().toLowerCase()
    const matches = (title: string) => !q || matchesIssueText(title, q, filter.searchMode)
    const selectedProject = (id: number) => !filter.projectIds?.length || filter.projectIds.includes(id)
    const selectedMilestone = (id: number) => !filter.milestoneIds?.length || filter.milestoneIds.includes(id)
    const projectIds = new Set(projects.filter(p => matchesProjectState(p, filter.state)).map(p => p.id))
    const unassigned = new Set<number>()
    for (const issue of issues) {
      if (issue.pull_request) continue
      const milestone = issue.milestone
      if (milestone && !milestoneMap.has(milestone.id)) milestoneMap.set(milestone.id, milestone)
      for (const p of projectGroupIds(issue)) {
        if (!matchesProject(issue, p, filter)) continue
        projectIds.add(p)
        if (!milestone) unassigned.add(p)
      }
    }
    // Milestones are repository-wide. Only the issue counts depend on project membership.
    const available = [...milestoneMap.values()].filter(m => matchesMilestoneState(m, filter.state) && selectedMilestone(m.id))
    if (!projects.length && !projectIds.size && available.length) projectIds.add(0)
    const matching = q ? available.filter(m => matches(m.title)) : available
    for (const p of projectIds) {
      if (!selectedProject(p)) continue
      const projectMatches = matches(projectTitle(p, titles))
      if (projectMatches && !filter.milestoneIds?.length) projectNode(p)
      for (const m of projectMatches ? available : matching) milestoneNode(p, m.id)
      if (unassigned.has(p) && selectedMilestone(0) && (projectMatches || matches('未分配里程碑'))) milestoneNode(p, 0)
    }
  }
  for (const issue of filterIssues(issues, filter, today, searchFields).sort((a, b) => b.updated_at.localeCompare(a.updated_at) || b.number - a.number)) {
    const m = issue.milestone?.id || 0
    if (issue.milestone && !milestoneMap.has(m)) milestoneMap.set(m, issue.milestone)
    for (const p of projectGroupIds(issue)) {
      if (!matchesProject(issue, p, filter)) continue
      const group = milestoneNode(p, m)
      group.children!.push({ key: `${group.key}:i:${issue.number}`, kind: 'issue', projectId: p, milestoneId: m, issueNumber: issue.number, issueId: issue.id, label: issue.title, count: 1, state: issue.state, dueDate: calendarDate(issue.due_date), assignees: issue.assignees || [], labels: issue.labels || [] })
      roots.get(p)!.count++; group.count++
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
