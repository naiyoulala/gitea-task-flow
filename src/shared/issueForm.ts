import { calendarDate } from './dates'
import { issueProjectIds } from './issueProjects'
import type { Issue, IssueInput } from './types'

export const metadataFields = [
  { key: 'project', formLabel: '项目' },
  { key: 'milestone', formLabel: '里程碑' },
  { key: 'assignees', formLabel: '负责人' },
  { key: 'labels', formLabel: '标签管理' },
  { key: 'dueDate', formLabel: '截止时间' }
] as const
export type MetadataField = typeof metadataFields[number]['key']

export function issueForm(issue?: Issue): IssueInput {
  return {
    title: issue?.title || '', body: issue?.body || '',
    project: issue?.projects !== undefined ? issueProjectIds(issue) : issue?.project_id || 0, milestone: issue?.milestone?.id || 0,
    dueDate: calendarDate(issue?.due_date),
    assignees: issue?.assignees?.map(user => user.login) || [],
    labels: issue?.labels?.map(label => label.id) || []
  }
}
