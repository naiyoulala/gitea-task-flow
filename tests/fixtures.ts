import type { ConnectionInput, Issue, IssueInput, Milestone, Project, Repository, Snapshot } from '../src/shared/types'
export const connection: ConnectionInput = { baseUrl: 'http://gitea.test', username: 'tester', password: 'fixture-password', remember: false }
export const project: Project = { id: 1, title: '示例项目', description: '说明', is_closed: false }
export const milestone: Milestone = { id: 10, title: '第一阶段', description: '', state: 'open', due_on: '2026-11-13T00:00:00Z' }
export const issue: Issue = { id: 100, number: 1, title: '整理工作需求', body: '验收标准', state: 'open', project_id: 1, milestone, assignees: [{ id: 1, login: 'tester' }], labels: [], user: { id: 1, login: 'tester' }, created_at: '2026-11-01T00:00:00Z', updated_at: '2026-11-02T00:00:00Z', due_date: '2026-11-13T00:00:00Z', html_url: 'http://gitea.test/team/repo/issues/1', content_version: 2, comments: 0 }
export const input: IssueInput = { title: '更新工作需求', body: '新的验收标准', project: 1, milestone: 10, assignees: ['tester'], labels: [], dueDate: '2026-11-13' }
export const repository: Repository = { id: 1, full_name: 'team/repo', name: 'repo', owner: { id: 2, login: 'team' }, archived: false, has_issues: true, permissions: { admin: false, push: true, pull: true } }
export const snapshot: Snapshot = { repository, projects: [project], milestones: [milestone], issues: [issue], assignees: [issue.user], labels: [] }
