import { createPinia, setActivePinia } from 'pinia'
import { effectScope, nextTick, ref } from 'vue'
import { afterEach, expect, it, vi } from 'vitest'
import { useIssueSearch } from '../src/renderer/src/useIssueSearch'
import { useWorkspace } from '../src/renderer/src/store'
import type { Context, IssueSearchSource, Result } from '../src/shared/types'
import { issue, snapshot } from './fixtures'

afterEach(() => vi.unstubAllGlobals())

it('按需读取各仓库的搜索字段，保留部分成功结果，重试时只读取缺失部分', async () => {
  setActivePinia(createPinia())
  let fail = true
  const read = vi.fn(async (context: Context, number: number, source: IssueSearchSource) => {
    if (source === 'attachments' && fail) return { ok: false, error: { code: 'NETWORK', message: '读取失败' } }
    return { ok: true, data: [context.repo + '/' + number + '/' + source] }
  })
  vi.stubGlobal('window', { taskflow: { issueSearchFields: read } })
  const store = useWorkspace()
  for (const repo of ['team/a', 'team/b']) {
    store.workspaces[repo] = { context: { generation: 1, repo }, snapshot: { ...snapshot, issues: [{ ...issue, comments: 1 }] } }
  }
  const active = ref(false), scope = effectScope()
  const search = scope.run(() => useIssueSearch(active))!
  const a = store.workspaces['team/a'].snapshot.issues[0], b = store.workspaces['team/b'].snapshot.issues[0]
  expect(read).not.toHaveBeenCalled()
  active.value = true
  await vi.waitFor(() => expect(search.incomplete.value && !search.loading.value).toBe(true))
  expect(search.searchFields(a)).toEqual(['team/a/1/comments'])
  expect(search.searchFields(b)).toEqual(['team/b/1/comments'])
  active.value = false
  await nextTick()
  fail = false
  active.value = true
  await vi.waitFor(() => expect(search.searchFields(a)).toContain('team/a/1/attachments'))
  expect(search.incomplete.value).toBe(false)
  expect(read).toHaveBeenCalledTimes(6)
  store.activate('team/a')
  store.issue = { ...issue }
  store.acceptComments([{ id: 11, body: '修改后的评论', user: issue.user, created_at: issue.created_at, updated_at: issue.updated_at }])
  expect(search.searchFields(a)).toEqual(['修改后的评论', 'team/a/1/attachments'])
  store.acceptComments([])
  expect(search.searchFields(a)).toEqual(['team/a/1/attachments'])
  scope.stop()
})

it('切换账号后同编号的新清单不接收旧搜索响应', async () => {
  setActivePinia(createPinia())
  let finish!: (result: Result<string[]>) => void
  const read = vi.fn().mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    .mockResolvedValue({ ok: true, data: ['新账号附件'] })
  vi.stubGlobal('window', { taskflow: { issueSearchFields: read } })
  const store = useWorkspace(), repo = 'team/a'
  store.workspaces[repo] = { context: { generation: 1, repo }, snapshot: structuredClone(snapshot) }
  const scope = effectScope(), search = scope.run(() => useIssueSearch(ref(true)))!
  store.clear()
  store.workspaces[repo] = { context: { generation: 2, repo }, snapshot: structuredClone(snapshot) }
  const latest = store.workspaces[repo].snapshot.issues[0]
  await vi.waitFor(() => expect(search.searchFields(latest)).toEqual(['新账号附件']))
  finish({ ok: true, data: ['旧账号附件'] })
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(search.searchFields(latest)).toEqual(['新账号附件'])
  expect(search.loading.value).toBe(false)
  scope.stop()
})
