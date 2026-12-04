import type { ClosedMilestones, Issue, Project } from './types'

export function issueProjectIds(issue: Issue): number[] {
  if (issue.projects !== undefined) return [...new Set((issue.projects || []).map(project => project.id))]
  return issue.project_id ? [issue.project_id] : []
}

export function projectGroupIds(issue: Issue): number[] {
  const ids = issueProjectIds(issue)
  return ids.length ? ids : [0]
}

export function inClosedMilestone(issue: Issue, groups?: ClosedMilestones): boolean {
  return projectGroupIds(issue).some(id => groups?.[id]?.includes(issue.milestone?.id || 0))
}

export function projectTitles(projects: Project[], issues: Issue[]): Map<number, string> {
  const titles = new Map(projects.map(project => [project.id, project.title]))
  for (const issue of issues) for (const project of issue.projects || []) {
    if (!titles.has(project.id)) titles.set(project.id, project.title)
  }
  return titles
}

export function projectTitle(id: number, titles: Map<number, string>): string {
  return id ? titles.get(id) || `未知项目 #${id}` : '未分配项目'
}
