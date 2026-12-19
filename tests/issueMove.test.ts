import { expect, it } from 'vitest'
import { issueMoveInput } from '../src/shared/issueMove'
import { issueForm } from '../src/shared/issueForm'
import type { TreeNode } from '../src/shared/types'
import { issue, project, milestone, snapshot } from './fixtures'

const context = { repo: 'team/repo', generation: 1 }
const second = { ...project, id: 2 }
const workspace = { context, snapshot: { ...snapshot, projects: [project, second, { ...project, id: 3, is_closed: true }],
  milestones: [milestone, { ...milestone, id: 11 }, { ...milestone, id: 12, state: 'closed' as const }] } }
const group: TreeNode = { key: 'project', label: '目标', kind: 'project', projectId: 2, count: 0 }
const stage: TreeNode = { ...group, kind: 'milestone', milestoneId: 11 }
const source: TreeNode = { ...stage, kind: 'issue', projectId: 1, milestoneId: 10, issueId: issue.id, issueNumber: issue.number }

it('keeps other fields and only changes the destination project and/or milestone', () => {
  const move = (target: TreeNode) => issueMoveInput(workspace, issue, source, target)
  expect(move(group)).toEqual({ ...issueForm(issue), project: 2 })
  expect(move(stage)).toEqual({ ...issueForm(issue), project: 2, milestone: 11 })
  expect(move({ ...stage, projectId: 1 })).toEqual({ ...issueForm(issue), milestone: 11 })
  expect(move({ ...stage, projectId: 0, milestoneId: 0 })).toEqual({ ...issueForm(issue), project: 0, milestone: 0 })
})

it('replaces only the dragged membership and avoids duplicates or implicit removal of all memberships', () => {
  const shared = { ...issue, projects: [project, { ...project, id: 4 }] }
  expect(issueMoveInput(workspace, shared, source, group)?.project).toEqual([2, 4])
  expect(issueMoveInput(workspace, shared, source, { ...group, projectId: 4 })?.project).toEqual([4])
  expect(issueMoveInput(workspace, shared, source, { ...group, projectId: 0 })).toBeUndefined()
  expect(issueMoveInput(workspace, { ...issue, projects: [project] }, source, { ...group, projectId: 0 })?.project).toEqual([])
  expect(issueMoveInput(workspace, { ...issue, projects: null }, { ...source, projectId: 0 }, group)?.project).toEqual([2])
})

it('rejects same-position, invalid, closed, stale, archived and cross-repository drops', () => {
  for (const target of [source, { ...group, kind: 'repository' as const }, { ...group, projectId: 1 },
    { ...stage, projectId: 1, milestoneId: 10 }, { ...group, projectId: 3 }, { ...group, projectId: 99 },
    { ...stage, milestoneId: 12 }, { ...stage, milestoneId: 99 }, { ...stage, repo: 'team/other' }]) {
    expect(issueMoveInput(workspace, issue, source, target)).toBeUndefined()
  }
  for (const from of [{ ...source, repo: 'team/other' }, { ...source, issueId: 2 }, { ...source, projectId: 2 }, { ...source, milestoneId: 11 }]) {
    expect(issueMoveInput(workspace, issue, from, stage)).toBeUndefined()
  }
  const archived = { ...workspace.snapshot, repository: { ...snapshot.repository, archived: true } }
  expect(issueMoveInput({ context, snapshot: archived }, issue, source, stage)).toBeUndefined()
})
