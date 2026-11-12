import { describe, expect, it } from 'vitest'
import { buildTree, filterIssues } from '../src/shared/tree'
import { issue, milestone, project } from './fixtures'
const all = { state: 'all' as const, search: '', assignee: '' }
describe('三级工作树', () => {
  it('里程碑按 ID 跨项目筛选，支持未分配和组合条件计数', () => {
    const items = [issue, { ...issue, number: 2, project_id: 2 }, { ...issue, number: 3, milestone: null }, { ...issue, number: 4, milestone: { ...milestone, id: 11, title: milestone.title } }, { ...issue, number: 5, state: 'closed' as const }]
    expect(filterIssues(items, { ...all, milestoneId: 0 }).map(i => i.number)).toEqual([3])
    expect(filterIssues(items, { ...all, milestoneId: 10, state: 'open' }).map(i => i.number)).toEqual([1, 2])
    const tree = buildTree('team/repo', items, [project], [milestone], { ...all, milestoneId: 10, state: 'open', projectId: 1, assignee: 'tester', search: '验收' })
    expect(tree[0].count).toBe(1)
    expect(tree[0].children![0].count).toBe(1)
    expect(filterIssues(items, { ...all, milestoneId: undefined })).toHaveLength(5)
  })
  it('同一个里程碑跨项目展示，节点标识唯一且不重复工作内容', () => {
    const tree = buildTree('team/repo', [issue, { ...issue, id: 101, number: 2, project_id: 2 }], [project, { ...project, id: 2, title: '另一个项目' }], [milestone], all)
    expect(tree).toHaveLength(2)
    expect(new Set(tree.map(p => p.children![0].key)).size).toBe(2)
    expect(tree.reduce((sum, p) => sum + p.count, 0)).toBe(2)
    expect(tree.every(p => p.children![0].children![0].kind === 'issue')).toBe(true)
  })
  it('保留未分配和未知项目，隐藏空项目，排除合并请求', () => {
    const tree = buildTree('team/repo', [{ ...issue, project_id: 0, milestone: null }, { ...issue, id: 2, number: 2, project_id: 999 }, { ...issue, id: 3, number: 3, pull_request: {} }], [project], [], all)
    expect(tree.map(p => p.label)).toEqual(['未分配项目', '未知项目 #999'])
    expect(tree[0].children![0].label).toBe('未分配里程碑')
    expect(tree.flatMap(p => p.children!.flatMap(m => m.children!))).toHaveLength(2)
  })
  it('按状态、负责人、编号和正文筛选并计算数量', () => {
    const issues = [issue, { ...issue, id: 2, number: 2, state: 'closed' as const, assignees: null }]
    expect(filterIssues(issues, { ...all, state: 'open', assignee: 'tester', search: '验收' })).toHaveLength(1)
    expect(filterIssues(issues, { ...all, search: '#2' })[0].number).toBe(2)
    expect(buildTree('team/repo', issues, [project], [milestone], { ...all, state: 'closed' })[0].count).toBe(1)
    expect(filterIssues(issues, { ...all, assignee: 'other' })).toHaveLength(0)
  })
  it('里程碑按截止日期正序，无日期置后；工作内容按更新时间倒序', () => {
    const later = { ...milestone, id: 11, due_on: '2026-12-01T00:00:00Z' }
    const tree = buildTree('team/repo', [issue, { ...issue, id: 2, number: 2, milestone: null }, { ...issue, id: 3, number: 3, milestone: later }, { ...issue, id: 4, number: 4, updated_at: '2026-11-10T00:00:00Z' }], [project], [milestone, later], all)
    expect(tree[0].children!.map(m => m.milestoneId)).toEqual([10, 11, 0])
    expect(tree[0].children![0].children!.map(i => i.issueNumber)).toEqual([4, 1])
  })
  it('没有截止日期时使用里程碑名称中的日期，未分配里程碑不着色', () => {
    const named = { ...milestone, due_on: '0001-01-01T00:00:00Z', title: '2026-11-06' }
    const tree = buildTree('team/repo', [{ ...issue, milestone: named }, { ...issue, number: 2, milestone: null }], [project], [named], all)
    expect(tree[0].children![0].dueDate).toBe('2026-11-06')
    expect(tree[0].children![1].dueDate).toBe('')
  })
  it('项目筛选支持未分配和未知项目，并与状态筛选共同计算数量', () => {
    const issues = [issue, { ...issue, number: 2, project_id: 0, milestone: null }, { ...issue, number: 3, project_id: 999 }, { ...issue, number: 4, project_id: 999, state: 'closed' as const }]
    expect(filterIssues(issues, { ...all, projectId: 0 }).map(i => i.number)).toEqual([2])
    const tree = buildTree('team/repo', issues, [project], [milestone], { ...all, projectId: 999, state: 'open' })
    expect(tree).toHaveLength(1)
    expect(tree[0].label).toBe('未知项目 #999')
    expect(tree[0].count).toBe(1)
    expect(filterIssues(issues, { ...all, projectId: undefined })).toHaveLength(4)
  })
  it('工作节点保留多位负责人和标签，并兼容未指派', () => {
    const labels = [{ id: 1, name: '待验收', color: '00ff00' }]
    const assignees = [...issue.assignees!, { id: 2, login: 'reviewer', full_name: '验收人' }]
    const tree = buildTree('team/repo', [{ ...issue, labels, assignees }, { ...issue, number: 2, assignees: null }], [project], [milestone], all)
    const leaves = tree[0].children![0].children!
    expect(leaves.find(i => i.issueNumber === 1)).toMatchObject({ labels, assignees })
    expect(leaves.find(i => i.issueNumber === 2)?.assignees).toEqual([])
  })
  it('标签按 ID 筛选，支持无标签、清空筛选及与其他条件组合计数', () => {
    const label = { id: 1, name: '待验收', color: '00ff00' }
    const issues = [
      { ...issue, labels: [label, { ...label, id: 2 }] },
      { ...issue, number: 2, project_id: 2, labels: [label] },
      { ...issue, number: 3, state: 'closed' as const, labels: [label] },
      { ...issue, number: 4, labels: [] },
      { ...issue, number: 5, labels: [{ ...label, id: 99 }] }
    ]
    expect(filterIssues(issues, { ...all, labelId: 1 }).map(i => i.number)).toEqual([1, 2, 3])
    expect(filterIssues(issues, { ...all, labelId: 0 }).map(i => i.number)).toEqual([4])
    expect(filterIssues(issues, { ...all, labelId: undefined })).toHaveLength(5)
    const tree = buildTree('team/repo', issues, [project], [milestone], { ...all, labelId: 1, state: 'open', projectId: 1, assignee: 'tester', search: '验收' })
    expect(tree).toHaveLength(1)
    expect(tree[0].count).toBe(1)
    expect(tree[0].children![0].count).toBe(1)
  })
})

it('目录遵循项目筛选顺序，工作内容更新和筛选不改变项目相对顺序', () => {
  const projects = [{ ...project, id: 2, title: 'Z' }, { ...project, id: 1, title: 'A' }]
  const issues = [
    { ...issue, project_id: 99, number: 1 },
    { ...issue, project_id: 1, number: 2 },
    { ...issue, project_id: 88, number: 3, updated_at: '2030-01-01T00:00:00Z' },
    { ...issue, project_id: 2, number: 4 },
    { ...issue, project_id: 0, number: 5 }
  ]
  expect(buildTree('team/repo', issues, projects, [], all).map(node => node.projectId)).toEqual([0, 2, 1, 99, 88])
  expect(buildTree('team/repo', issues, projects, [], { ...all, search: '#4' }).map(node => node.projectId)).toEqual([2])
})
