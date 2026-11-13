import { expect, it } from 'vitest'
import { buildTree, projectOptions } from '../src/shared/tree'
import { issue, project, snapshot } from './fixtures'
import type { Workspace } from '../src/shared/types'

const workspace = (repo: string): Workspace => ({ context: { generation: 1, repo }, snapshot: {
  ...snapshot, repository: { ...snapshot.repository, name: repo.split('/')[1], full_name: repo },
  projects: [{ ...project, id: 2, title: '同名项目' }, project, { ...project, id: 3, title: '空项目' }, { ...project, id: 4, title: '仅 PR' }],
  issues: [0, 1, 2, 99, 4].map((project_id, index) => ({ ...issue, id: index + 1, number: index + 1, project_id, ...(project_id === 4 ? { pull_request: {} } : {}) }))
} })

it('跨仓库汇总有工作内容的项目，与目录仓库和项目顺序一致', () => {
  const workspaces = [workspace('team/beta'), workspace('team/alpha')]
  const options = projectOptions(workspaces)
  const treeKeys = workspaces.flatMap(({ context, snapshot }) => buildTree(context.repo, snapshot.issues, snapshot.projects, [], { state: 'all', search: '', assignees: [] }).map(node => node.key))
  expect(options.map(option => option.key)).toEqual(treeKeys)
  expect(options.map(option => option.title)).toEqual(['beta-未分配项目', 'beta-同名项目', `beta-${project.title}`, 'beta-未知项目 #99', 'alpha-未分配项目', 'alpha-同名项目', `alpha-${project.title}`, 'alpha-未知项目 #99'])
  expect(new Set(options.map(option => option.key)).size).toBe(8)
})

it('同编号同名项目保留所属仓库，单仓库保持原显示名称', () => {
  const alpha = workspace('team/alpha'), beta = workspace('team/beta')
  const matches = projectOptions([alpha, beta]).filter(option => option.projectId === 2)
  expect(matches.map(option => option.repo)).toEqual(['team/alpha', 'team/beta'])
  expect(projectOptions([alpha]).map(option => option.title)).toEqual(['未分配项目', '同名项目', project.title, '未知项目 #99'])
})

it('刷新后没有工作内容的项目移除，空仓库不产生选项', () => {
  const alpha = workspace('team/alpha'), beta = workspace('team/beta')
  alpha.snapshot.issues = alpha.snapshot.issues.filter(issue => issue.project_id !== 2)
  beta.snapshot.issues = []
  expect(projectOptions([alpha, beta]).map(option => option.key)).toEqual(['team/alpha:p:0', 'team/alpha:p:1', 'team/alpha:p:99'])
  expect(projectOptions([])).toEqual([])
})
