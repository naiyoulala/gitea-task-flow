export interface McpReference {
  repo: string
  project: { id: number; title: string }
  milestone?: { id: number; title: string }
  issue?: { number: number; title: string }
}

export function formatMcpReference({ project, milestone, issue }: McpReference): string {
  const parts = ['mcp: gitea-task-flow', `项目: ${project.title}`]
  if (milestone) parts.push(`里程碑: ${milestone.title}`)
  if (issue) parts.push(`工单: #${issue.number} ${issue.title}`)
  return parts.join(' -> ').replace(/[\r\n\u2028\u2029]+/g, ' ')
}
