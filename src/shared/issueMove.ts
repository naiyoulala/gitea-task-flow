import { issueForm } from './issueForm'
import { projectGroupIds } from './issueProjects'
import type { Issue, IssueInput, TreeNode, Workspace } from './types'

export function issueMoveInput(workspace: Workspace, issue: Issue, source: TreeNode, target: TreeNode): IssueInput | undefined {
  const { context, snapshot } = workspace
  if (snapshot.repository.archived || source.kind !== 'issue' || (target.kind !== 'project' && target.kind !== 'milestone')) return
  if ((source.repo ?? context.repo) !== context.repo || (target.repo ?? context.repo) !== context.repo) return
  if (source.issueId !== issue.id || source.issueNumber !== issue.number || source.milestoneId !== (issue.milestone?.id ?? 0)) return

  const projects = projectGroupIds(issue)
  if (!projects.includes(source.projectId)) return
  const project = target.projectId
  const milestone = target.kind === 'milestone' ? target.milestoneId : source.milestoneId
  if (milestone === undefined || (project === source.projectId && milestone === source.milestoneId)) return
  if (milestone && milestone !== source.milestoneId && !snapshot.milestones.some(m => m.id === milestone && m.state === 'open')) return
  if (project && !projects.includes(project) && !snapshot.projects.some(p => p.id === project && !p.is_closed)) return
  // Moving one occurrence to "unassigned" must never delete unrelated memberships.
  if (!project && projects.length > 1) return

  const input = issueForm(issue)
  input.milestone = milestone
  if (project !== source.projectId) {
    input.project = Array.isArray(input.project)
      ? [...new Set(projects.map(id => id === source.projectId ? project : id).filter(Boolean))]
      : project
  }
  return input
}
