import { computed, nextTick, ref } from 'vue'
import { expect, it } from 'vitest'
import { metadataOptions, useMetadataFilter } from '../src/renderer/src/repositoryMetadataFilters'
import { issue, milestone, snapshot } from './fixtures'

function workspace(repo: string) {
  const label = { id: 1, name: '待办', color: '123456' }
  return { context: { generation: 1, repo }, snapshot: {
    ...snapshot, repository: { ...snapshot.repository, name: 'app', full_name: repo },
    labels: [label], milestones: [], issues: [{ ...issue, labels: [label], milestone: { ...milestone, state: 'closed' as const } }]
  } }
}

it('单仓库保留原名，跨组织的同名仓库显示完整路径，并补全工作内容上的里程碑', () => {
  const alpha = workspace('alpha/app'), beta = workspace('beta/app')
  const single = metadataOptions([alpha])
  expect(single.labels.map(option => option.title)).toEqual(['无标签', '待办'])
  expect(single.milestones.map(option => option.title)).toEqual(['未分配里程碑', '第一阶段（已关闭）'])
  const both = metadataOptions([alpha, beta])
  expect(both.labels.map(option => option.title)).toEqual(['无标签', 'alpha/app/待办', 'beta/app/待办'])
  expect(both.milestones.map(option => option.title)).toEqual(['未分配里程碑', 'alpha/app/第一阶段（已关闭）', 'beta/app/第一阶段（已关闭）'])
})

it('无标签适用于各仓库，刷新移除失效选择并保留仍然可用的选项', async () => {
  const alpha = workspace('alpha/app'), beta = workspace('beta/app')
  const workspaces = ref([alpha, beta])
  const options = computed(() => metadataOptions(workspaces.value).labels)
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
