import { computed, nextTick, ref } from 'vue'
import { expect, it } from 'vitest'
import { metadataOptions, useMetadataFilter } from '../src/renderer/src/repositoryMetadataFilters'
import { issue, milestone, snapshot } from './fixtures'
import type { Workspace } from '../src/shared/types'

const range = { since: '2026-11-01T00:00:00Z', before: '2026-11-15T00:00:00Z' }
const openScope = { state: 'open' as const, range }

function workspace(repo: string): Workspace {
  const label = { id: 1, name: '待办', color: '123456' }
  return { context: { generation: 1, repo }, snapshot: {
    ...snapshot, repository: { ...snapshot.repository, name: 'app', full_name: repo },
    labels: [label], milestones: [], issues: [{ ...issue, labels: [label], milestone: { ...milestone, state: 'closed' as const } }]
  } }
}

it('单仓库保留原名，跨组织的同名仓库显示完整路径，并补全工作内容上的里程碑', () => {
  const alpha = workspace('alpha/app'), beta = workspace('beta/app')
  const single = metadataOptions([alpha], openScope)
  expect(single.labels.map(option => option.title)).toEqual(['无标签', '待办'])
  expect(single.milestones.map(option => option.title)).toEqual(['第一阶段（已关闭）'])
  const both = metadataOptions([alpha, beta], openScope)
  expect(both.labels.map(option => option.title)).toEqual(['无标签', 'alpha/app/待办', 'beta/app/待办'])
  expect(both.milestones.map(option => option.title)).toEqual(['alpha/app/第一阶段（已关闭）', 'beta/app/第一阶段（已关闭）'])
})

it('只列出所选工作状态和更新时间范围内有工作内容的里程碑', () => {
  const repo = workspace('alpha/app')
  const older = { ...milestone, id: 20 }, unused = { ...milestone, id: 30 }
  repo.snapshot.milestones = [older, unused]
  repo.snapshot.issues = [
    { ...issue, milestone: older, updated_at: '2026-10-31T23:59:59Z' },
    { ...issue, state: 'closed', updated_at: range.since },
    { ...issue, milestone: null, updated_at: range.before },
    { ...issue, milestone: unused, pull_request: {} }
  ]
  const ids = (state: 'open' | 'all' | 'closed') => metadataOptions([repo], { state, range }).milestones.map(option => option.id)
  expect(ids('open')).toEqual([0, 20])
  expect(ids('all')).toEqual([0, 10])
  expect(ids('closed')).toEqual([10])
  repo.snapshot.issues = []
  expect(ids('all')).toEqual([])
  expect(metadataOptions([repo], openScope, true).milestones.map(m => m.id)).toEqual([20, 30])
  expect(metadataOptions([repo], { state: 'closed', range }, true).milestones).toEqual([])
})

it('无标签适用于各仓库，刷新移除失效选择并保留仍然可用的选项', async () => {
  const alpha = workspace('alpha/app'), beta = workspace('beta/app')
  const workspaces = ref([alpha, beta])
  const options = computed(() => metadataOptions(workspaces.value, openScope).labels)
  const { keys, idsFor } = useMetadataFilter(options)
  keys.value = [options.value[0].key, options.value[2].key]
  expect(idsFor('alpha/app')).toEqual([0])
  expect(idsFor('beta/app')).toEqual([0, 1])
  workspaces.value = [beta]
  await nextTick()
  expect(idsFor('beta/app')).toEqual([0, 1])
  workspaces.value = [alpha]
  await nextTick()
  expect(keys.value).toEqual([options.value[0].key])
})
