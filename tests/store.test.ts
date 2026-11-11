import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useWorkspace } from '../src/renderer/src/store'
import { snapshot, issue } from './fixtures'
describe('界面状态', () => {
  beforeEach(() => { setActivePinia(createPinia()) })
  it('切换仓库后忽略旧的仓库响应', async () => {
    let finish!: (value: unknown) => void
    vi.stubGlobal('window', { taskflow: { selectRepository: vi.fn().mockImplementationOnce(() => new Promise(resolve => { finish = resolve })).mockResolvedValueOnce({ ok: true, data: { context: { generation: 2, repo: 'team/new' }, snapshot } }) } })
    const store = useWorkspace(), old = store.select('team/old'); await store.select('team/new')
    finish({ ok: true, data: { context: { generation: 1, repo: 'team/old' }, snapshot } }); await old
    expect(store.context?.repo).toBe('team/new')
  })
  it('切换树分组后忽略迟到详情', async () => {
    let finish!: (value: unknown) => void
    vi.stubGlobal('window', { taskflow: { detail: () => new Promise(resolve => { finish = resolve }) } })
    const store = useWorkspace(); store.context = { generation: 1, repo: 'team/repo' }
    const pending = store.selectIssue(1); store.clearDetail()
    finish({ ok: true, data: { issue, comments: [] } }); await pending
    expect(store.issue).toBeUndefined(); expect(store.detailLoading).toBe(false)
  })
  it('刷新失败保留完整快照并标记过期；归档仓库不可写', async () => {
    vi.stubGlobal('window', { taskflow: { refresh: vi.fn().mockResolvedValue({ ok: false, error: { code: 'NETWORK', message: '网络失败' } }) } })
    const store = useWorkspace(); store.context = { generation: 1, repo: 'team/repo' }; store.snapshot = structuredClone(snapshot)
    await expect(store.refresh()).rejects.toThrow('网络失败')
    expect(store.snapshot?.issues).toHaveLength(1); expect(store.stale).toBe(true)
    store.snapshot!.repository.archived = true; expect(store.canWrite).toBe(false)
  })
})
