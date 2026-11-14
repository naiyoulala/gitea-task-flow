import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { changeScope, FileChangeStorage, IssueChangeTracker, MemoryChangeStorage, type ChangeStorage } from '../src/main/issueChanges'
import { issue } from './fixtures'
import type { Issue } from '../src/shared/types'

const key = changeScope('https://gitea.test', 1, 1)
const check = () => {}
const item = (patch: Partial<Issue> = {}): Issue => ({ ...issue, comments: 1, ...patch })
const observe = async (tracker: IssueChangeTracker, issues: Issue[], scope = key) => tracker.observe(scope, issues, (await tracker.read(scope, check)).revision, check)
const ack = async (tracker: IssueChangeTracker, value: Issue, scope = key) => {
  const version = await tracker.capture(scope, value.number, check)
  return tracker.acknowledge(scope, value.number, tracker.receipt(scope, value, version), check)
}
const directories: string[] = []
afterEach(async () => { for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true }) })
async function directory(): Promise<string> { const value = await mkdtemp(join(tmpdir(), 'taskflow-changes-')); directories.push(value); return value }

describe('未关闭工作内容变更比对', () => {
  it('首次及空列表建立基线，新增标记保持到查看，新增优先', async () => {
    const tracker = new IssueChangeTracker()
    expect((await observe(tracker, [])).items).toEqual({})
    expect((await observe(tracker, [item()])).items[issue.id]).toEqual({ kind: 'new', body: false, comments: false })
    const changed = item({ body: '正文变化', comments: 2 })
    expect((await observe(tracker, [changed])).items[issue.id]).toEqual({ kind: 'new', body: true, comments: true })
    expect((await observe(tracker, [changed])).items[issue.id].kind).toBe('new')
    expect((await ack(tracker, changed)).items).toEqual({})
    expect((await observe(tracker, [changed])).items).toEqual({})
  })
  it('仅正文原文和评论增加触发，元数据和评论减少不触发', async () => {
    const tracker = new IssueChangeTracker()
    expect((await observe(tracker, [item()])).items).toEqual({})
    const metadata = item({ title: '改标题', labels: [], assignees: [], milestone: null, project_id: 99, updated_at: '2026-11-12T01:00:00Z', content_version: 99 })
    expect((await observe(tracker, [metadata])).items).toEqual({})
    const fewer = { ...metadata, comments: 0 }
    expect((await observe(tracker, [fewer])).items).toEqual({})
    const whitespace = { ...fewer, body: `${fewer.body} ` }
    expect((await observe(tracker, [whitespace])).items[issue.id]).toEqual({ kind: 'changed', body: true, comments: false })
    expect((await observe(tracker, [{ ...whitespace, comments: 1 }])).items[issue.id]).toEqual({ kind: 'changed', body: true, comments: true })
  })
  it('未读变化即使正文恢复原样也保留，已读后再修改重新标记', async () => {
    const tracker = new IssueChangeTracker()
    await observe(tracker, [item()])
    await observe(tracker, [item({ body: '第二版' })])
    expect((await observe(tracker, [item()])).items[issue.id].body).toBe(true)
    await ack(tracker, item())
    expect((await observe(tracker, [item({ body: '第三版' })])).items[issue.id].kind).toBe('changed')
  })
  it('完整列表移除已关闭条目，重新出现视为新增，忽略 PR', async () => {
    const tracker = new IssueChangeTracker()
    await observe(tracker, [item()])
    await observe(tracker, [item({ body: '修改' })])
    expect((await observe(tracker, [item({ state: 'closed' })])).items).toEqual({})
    expect((await observe(tracker, [item()])).items[issue.id].kind).toBe('new')
    expect((await observe(tracker, [item({ pull_request: {} })])).items).toEqual({})
  })
  it('服务器、账号、仓库分别隔离，同编号不同 ID 不复用', async () => {
    const tracker = new IssueChangeTracker()
    await observe(tracker, [item()])
    await observe(tracker, [item({ body: '修改' })])
    for (const scope of [changeScope('https://other.test', 1, 1), changeScope('https://gitea.test', 2, 1), changeScope('https://gitea.test', 1, 2)]) {
      expect((await observe(tracker, [item()], scope)).items).toEqual({})
    }
    const replacement = item({ id: 999 })
    expect((await observe(tracker, [replacement])).items).toEqual({ 999: { kind: 'new', body: false, comments: false } })
  })
  it('已读基线采用展示的最新详情，避免下次刷新重复提示', async () => {
    const tracker = new IssueChangeTracker()
    await observe(tracker, [item()])
    const newer = item({ body: '详情比列表更新', comments: 3 })
    await ack(tracker, newer)
    expect((await observe(tracker, [newer])).items).toEqual({})
  })
  it('读取记录本身不更新基线或清除标记', async () => {
    const tracker = new IssueChangeTracker()
    await observe(tracker, [item()])
    const value = await observe(tracker, [item({ comments: 2 })])
    expect(await tracker.read(key, check)).toEqual(value)
    expect(await tracker.read(key, check)).toEqual(value)
  })
})

describe('已读确认与刷新并发', () => {
  it('详情请求期间发生新变化，旧详情不能清除新标记', async () => {
    const tracker = new IssueChangeTracker()
    await observe(tracker, [item()])
    const version = await tracker.capture(key, issue.number, check)
    await observe(tracker, [item({ body: '更新' })])
    const token = tracker.receipt(key, item(), version)
    expect((await tracker.acknowledge(key, issue.number, token, check)).items[issue.id].body).toBe(true)
  })
  it('查看后才返回的旧列表不能恢复标记或删除已读基线', async () => {
    const tracker = new IssueChangeTracker()
    const old = item(), newer = item({ body: '已查看', comments: 2 })
    await observe(tracker, [old])
    const started = (await tracker.read(key, check)).revision
    await ack(tracker, newer)
    expect((await tracker.observe(key, [old], started, check)).items).toEqual({})
    await tracker.observe(key, [], started, check)
    expect((await observe(tracker, [newer])).items).toEqual({})
  })
  it('评论减少也使旧凭据失效；无变化刷新不使详情凭据失效', async () => {
    const tracker = new IssueChangeTracker()
    const changed = item({ body: '更新', comments: 3 })
    await observe(tracker, [item()]); await observe(tracker, [changed])
    const version = await tracker.capture(key, issue.number, check)
    const token = tracker.receipt(key, changed, version)
    await observe(tracker, [changed])
    expect((await tracker.acknowledge(key, issue.number, token, check)).items).toEqual({})
    const second = await tracker.capture(key, issue.number, check)
    const outdated = tracker.receipt(key, changed, second)
    await observe(tracker, [item({ body: '另一个版本', comments: 1 })])
    expect((await tracker.acknowledge(key, issue.number, outdated, check)).items[issue.id].body).toBe(true)
  })
  it('退出会话销毁凭据，跨仓库、错误编号及重复凭据不能确认', async () => {
    const tracker = new IssueChangeTracker()
    await observe(tracker, [item()]); await observe(tracker, [item({ comments: 2 })])
    const token = tracker.receipt(key, item({ comments: 2 }), await tracker.capture(key, issue.number, check))
    await tracker.acknowledge(key, issue.number + 1, token, check)
    expect((await tracker.read(key, check)).items[issue.id]).toBeDefined()
    tracker.clearReceipts()
    expect((await tracker.acknowledge(key, issue.number, token, check)).items[issue.id]).toBeDefined()
  })
  it('取消的加载不改动内存和持久化基线', async () => {
    const storage = new MemoryChangeStorage(), tracker = new IssueChangeTracker(storage)
    await observe(tracker, [item()])
    const before = await storage.load(key)
    await expect(tracker.observe(key, [item({ body: '迟到' })], 1, () => { throw new Error('cancelled') })).rejects.toThrow('cancelled')
    expect(await storage.load(key)).toEqual(before)
    expect((await observe(tracker, [item()])).items).toEqual({})
  })
})

describe('应用内写入同步基线', () => {
  it('本地新建和连续保存正文不标记，重启后仍生效，其他人的修改仍提示', async () => {
    const storage = new FileChangeStorage(await directory()), tracker = new IssueChangeTracker(storage)
    await observe(tracker, [])
    const created = item(), edited = item({ body: '应用内修改' })
    await tracker.saveLocalIssue(key, async () => created, undefined, check)
    expect((await observe(tracker, [created])).items).toEqual({})
    await tracker.saveLocalIssue(key, async () => edited, created, check)
    const restarted = new IssueChangeTracker(storage)
    expect((await observe(restarted, [edited])).items).toEqual({})
    expect((await observe(restarted, [{ ...edited, body: '其他人修改' }])).items[issue.id].body).toBe(true)
  })
  it('本人评论只增加一条基线，保留并发评论及正文变化', async () => {
    const tracker = new IssueChangeTracker()
    await observe(tracker, [item()])
    await tracker.changeLocalCommentCount(key, issue.number, 1, async () => ({ id: 10 }), check)
    expect((await observe(tracker, [item({ comments: 2 })])).items).toEqual({})
    await tracker.changeLocalCommentCount(key, issue.number, 1, async () => ({ id: 11 }), check)
    const value = await observe(tracker, [item({ body: '同时被别人修改', comments: 4 })])
    expect(value.items[issue.id]).toEqual({ kind: 'changed', body: true, comments: true })
  })
  it('删除一条评论后仍能发现同时新增的评论', async () => {
    const tracker = new IssueChangeTracker()
    await observe(tracker, [item()])
    await tracker.changeLocalCommentCount(key, issue.number, -1, async () => {}, check)
    expect((await observe(tracker, [item()])).items[issue.id]?.comments).toBe(true)
  })
  it('保存正文不能吞掉并发评论，改标题不能清除既有未读正文', async () => {
    const tracker = new IssueChangeTracker()
    await observe(tracker, [item()])
    const edited = item({ body: '自己编辑', comments: 3 })
    await tracker.saveLocalIssue(key, async () => edited, item(), check)
    expect((await observe(tracker, [edited])).items[issue.id]).toEqual({ kind: 'changed', body: false, comments: true })
    const external = { ...edited, body: '他人修改' }
    await observe(tracker, [external])
    await tracker.saveLocalIssue(key, async () => ({ ...external, title: '自己改标题' }), external, check)
    expect((await tracker.read(key, check)).items[issue.id]).toEqual({ kind: 'changed', body: true, comments: true })
  })
  it('自己评论不会清除此前其他人产生的新增或变更标记', async () => {
    const tracker = new IssueChangeTracker()
    await observe(tracker, [])
    await observe(tracker, [item()])
    await tracker.changeLocalCommentCount(key, issue.number, 1, async () => true, check)
    expect((await observe(tracker, [item({ comments: 2 })])).items[issue.id].kind).toBe('new')
  })
  it('旧列表在本地新建后返回，不移除基线或重新标为新增', async () => {
    const tracker = new IssueChangeTracker()
    const started = (await observe(tracker, [])).revision
    await tracker.saveLocalIssue(key, async () => item(), undefined, check)
    await tracker.observe(key, [], started, check)
    expect((await observe(tracker, [item()])).items).toEqual({})
  })
  it('评论进行中返回的刷新排队，不能提前把自己的评论标成变化', async () => {
    const tracker = new IssueChangeTracker()
    const started = (await observe(tracker, [item()])).revision
    let finish!: () => void
    const posted = tracker.changeLocalCommentCount(key, issue.number, 1, () => new Promise<void>(resolve => { finish = resolve }), check)
    // Wait until the transaction enters its remote write.
    await new Promise(resolve => setTimeout(resolve, 0))
    const refreshed = tracker.observe(key, [item({ comments: 2 })], started, check)
    finish(); await posted
    expect((await refreshed).items).toEqual({})
    expect((await observe(tracker, [item({ comments: 2 })])).items).toEqual({})
  })
  it('远端保存和评论失败不改基线，失败后仍可继续处理', async () => {
    const tracker = new IssueChangeTracker()
    const before = await observe(tracker, [item()])
    const fail = async (): Promise<never> => { throw new Error('network') }
    await expect(tracker.saveLocalIssue(key, fail, item(), check)).rejects.toThrow('network')
    await expect(tracker.changeLocalCommentCount(key, issue.number, 1, fail, check)).rejects.toThrow('network')
    expect(await tracker.read(key, check)).toEqual(before)
    expect((await observe(tracker, [item({ comments: 2 })])).items[issue.id].comments).toBe(true)
  })
  it('写入失败不伪装成远端保存失败，保留警告并继续本次会话跟踪', async () => {
    const tracker = new IssueChangeTracker({ load: async () => ({}), save: async () => { throw new Error('disk full') } })
    await observe(tracker, [])
    expect(await tracker.saveLocalIssue(key, async () => item(), undefined, check)).toEqual(item())
    expect((await tracker.read(key, check)).warning).toContain('无法保存')
    expect((await observe(tracker, [item()])).items).toEqual({})
  })
  it('本地写入后旧已读凭据失效，不回退评论基线；仓库之间隔离', async () => {
    const tracker = new IssueChangeTracker(), other = changeScope('https://gitea.test', 1, 2)
    await observe(tracker, [item()]); await observe(tracker, [item()], other)
    const token = tracker.receipt(key, item(), await tracker.capture(key, issue.number, check))
    await tracker.changeLocalCommentCount(key, issue.number, 1, async () => true, check)
    await tracker.acknowledge(key, issue.number, token, check)
    expect((await observe(tracker, [item({ comments: 2 })])).items).toEqual({})
    expect((await observe(tracker, [item({ comments: 2 })], other)).items[issue.id].comments).toBe(true)
  })
})

describe('本地持久化与恢复', () => {
  it('清理为空清单后重现视为新增，重复清理不产生标记', async () => {
    const storage = new MemoryChangeStorage(), tracker = new IssueChangeTracker(storage)
    await observe(tracker, [item()]); await observe(tracker, [item({ comments: 2 })])
    await tracker.reset([{ key, issues: [] }], check)
    await tracker.reset([{ key, issues: [] }], check)
    const restarted = new IssueChangeTracker(storage)
    expect((await observe(restarted, [item()])).items[issue.id].kind).toBe('new')
  })
  it('清理使旧详情凭据失效，迟到列表不能覆盖清理时的最新基线', async () => {
    const tracker = new IssueChangeTracker()
    await observe(tracker, [item()])
    const started = (await tracker.read(key, check)).revision
    const token = tracker.receipt(key, item(), await tracker.capture(key, issue.number, check))
    const latest = item({ body: '清理时最新正文', comments: 3 })
    await tracker.reset([{ key, issues: [latest] }], check)
    await tracker.acknowledge(key, issue.number, token, check)
    expect((await tracker.observe(key, [], started, check)).items).toEqual({})
    expect((await observe(tracker, [latest])).items).toEqual({})
    expect((await observe(tracker, [{ ...latest, comments: 4 }])).items[issue.id].comments).toBe(true)
  })
  it('清理写入失败必须警告，重启恢复磁盘旧标记，重试成功后恢复一致', async () => {
    const memory = new MemoryChangeStorage()
    let fail = false
    const tracker = new IssueChangeTracker({ load: key => memory.load(key), save: async (...args) => { if (fail) throw new Error('disk full'); await memory.save(...args) } })
    const latest = item({ body: '修改' })
    await observe(tracker, [item()]); await observe(tracker, [latest])
    fail = true
    const [result] = await tracker.reset([{ key, issues: [latest] }], check)
    expect(result.items).toEqual({}); expect(result.warning).toContain('无法保存')
    expect((await new IssueChangeTracker(memory).read(key, check)).items[issue.id]).toBeDefined()
    fail = false
    expect((await tracker.reset([{ key, issues: [latest] }], check))[0].warning).toBeUndefined()
    expect((await observe(new IssueChangeTracker(memory), [latest])).items).toEqual({})
  })
  it('并行刷新和确认串行写入，重启结果与最后事务相同', async () => {
    const storage = new FileChangeStorage(await directory()), tracker = new IssueChangeTracker(storage)
    await observe(tracker, [item()])
    const changed = item({ body: '新正文' })
    await observe(tracker, [changed])
    const token = tracker.receipt(key, changed, await tracker.capture(key, issue.number, check))
    const started = (await tracker.read(key, check)).revision
    const results = await Promise.all([
      tracker.acknowledge(key, issue.number, token, check),
      tracker.observe(key, [item()], started, check)
    ])
    expect(results.every(result => Object.keys(result.items).length === 0)).toBe(true)
    expect((await observe(new IssueChangeTracker(storage), [changed])).items).toEqual({})
  })
  it('其他仓库凭据和已关闭详情不能清除当前仓库标记', async () => {
    const tracker = new IssueChangeTracker(), other = changeScope('https://gitea.test', 1, 2)
    for (const scope of [key, other]) { await observe(tracker, [item()], scope); await observe(tracker, [item({ comments: 2 })], scope) }
    const version = await tracker.capture(key, issue.number, check)
    const token = tracker.receipt(key, item({ comments: 2 }), version)
    expect((await tracker.acknowledge(other, issue.number, token, check)).items[issue.id]).toBeDefined()
    expect((await tracker.acknowledge(key, issue.number, token, check)).items).toEqual({})
    expect((await ack(tracker, item({ state: 'closed', comments: 2 }), other)).items[issue.id]).toBeDefined()
  })
  it('一键清理写入最新基线，重启后不再显示旧通知', async () => {
    const storage = new FileChangeStorage(await directory()), tracker = new IssueChangeTracker(storage)
    await observe(tracker, [item()]); await observe(tracker, [item({ body: '未读变化' })])
    const latest = item({ body: '清理时最新正文', comments: 5 })
    expect((await tracker.reset([{ key, issues: [latest] }], check))[0].items).toEqual({})
    const restarted = new IssueChangeTracker(storage)
    expect((await observe(restarted, [latest])).items).toEqual({})
    expect((await observe(restarted, [{ ...latest, comments: 6 }])).items[issue.id].comments).toBe(true)
  })
  it('重启保留未读与已读状态，文件只保存摘要且无业务正文', async () => {
    const path = await directory(), storage = new FileChangeStorage(path)
    let tracker = new IssueChangeTracker(storage)
    await observe(tracker, [item()])
    const changed = item({ body: 'PRIVATE BODY: 只能存摘要', comments: 2 })
    await observe(tracker, [changed])
    tracker = new IssueChangeTracker(storage)
    expect((await observe(tracker, [changed])).items[issue.id].body).toBe(true)
    await ack(tracker, changed)
    tracker = new IssueChangeTracker(storage)
    expect((await observe(tracker, [changed])).items).toEqual({})
    const files = await readdir(path)
    expect(files).toEqual([`${key}.json`])
    expect(await readFile(join(path, files[0]), 'utf8')).not.toContain('PRIVATE BODY')
  })
  it.each(['broken json', JSON.stringify({ schema: 1, initialized: true, revision: 1, entries: { 1: null } }), JSON.stringify({ schema: 2, initialized: true, revision: 1, entries: {} })])('损坏文件保留副本，重新建立基线：%s', async raw => {
    const path = await directory()
    await writeFile(join(path, `${key}.json`), raw)
    const tracker = new IssueChangeTracker(new FileChangeStorage(path))
    const value = await observe(tracker, [item()])
    expect(value.items).toEqual({})
    expect(value.warning).toContain('损坏')
    const backup = (await readdir(path)).find(name => name.includes('.corrupt-'))!
    expect(await readFile(join(path, backup), 'utf8')).toBe(raw)
  })
  it('写入失败继续跟踪并警告，后续写入成功恢复持久化', async () => {
    const memory = new MemoryChangeStorage()
    let fail = false
    const storage: ChangeStorage = { load: key => memory.load(key), save: async (...args) => { if (fail) throw new Error('disk full'); await memory.save(...args) } }
    const tracker = new IssueChangeTracker(storage)
    await observe(tracker, [item()]); fail = true
    const changed = item({ body: '修改' })
    expect((await observe(tracker, [changed])).warning).toContain('无法保存')
    expect((await tracker.read(key, check)).items[issue.id].body).toBe(true)
    const acknowledged = await ack(tracker, changed)
    expect(acknowledged.items).toEqual({}); expect(acknowledged.warning).toContain('无法保存')
    fail = false
    expect((await observe(tracker, [changed])).warning).toBeUndefined()
    expect((await new IssueChangeTracker(memory).read(key, check)).items).toEqual({})
  })
  it('读取失败不覆盖未知磁盘记录，只在会话内跟踪并警告', async () => {
    let writes = 0
    const tracker = new IssueChangeTracker({ load: async () => { throw new Error('access denied') }, save: async () => { writes++ } })
    expect((await observe(tracker, [item()])).warning).toContain('无法读取')
    expect((await observe(tracker, [item({ comments: 2 })])).items[issue.id].comments).toBe(true)
    expect(writes).toBe(0)
  })
  it('磁盘写入前取消不替换已有文件，临时文件被清理', async () => {
    const path = await directory(), storage = new FileChangeStorage(path)
    const tracker = new IssueChangeTracker(storage)
    await observe(tracker, [item()])
    const old = (await storage.load(key)).state!
    await expect(storage.save(key, { ...old, revision: 100 }, () => { throw new Error('cancelled') })).rejects.toThrow('cancelled')
    expect((await storage.load(key)).state).toEqual(old)
    expect(await readdir(path)).toEqual([`${key}.json`])
  })
})
