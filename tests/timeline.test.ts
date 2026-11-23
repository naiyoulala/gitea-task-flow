import { describe, expect, it, vi } from 'vitest'
import { GiteaClient } from '../src/main/api'
import { changeText, discussionTimeline, relativeTime } from '../src/shared/timeline'
import type { TimelineEvent } from '../src/shared/types'
import { connection, issue, milestone, project } from './fixtures'

const event: TimelineEvent = { id: 10, type: 'milestone', body: '', user: issue.user, created_at: '2026-11-01T00:00:00Z', updated_at: '2026-11-01T00:00:00Z', milestone }
const json = (data: unknown, total?: number, status = 200) => new Response(JSON.stringify(data), { status, headers: total === undefined ? {} : { 'x-total-count': String(total) } })

describe('工作内容变更记录', () => {
  it('分页读取所有评论及变更，去重排序并排除时间线中的重复评论', async () => {
    const fetcher = vi.fn<typeof fetch>(async value => {
      const url = new URL(String(value)), page = Number(url.searchParams.get('page'))
      if (url.pathname.endsWith('/timeline')) return json(page === 1 ? [{ ...event, id: 12, type: 'comment' }, { ...event, id: 11 }] : [event], 3)
      if (url.pathname.endsWith('/comments')) return json([{ ...event, id: page, body: `评论 ${page}` }], 2)
      if (url.pathname.endsWith('/assets')) return json([{ id: 12, name: '记录.txt' }])
      return json(issue)
    })
    const detail = await new GiteaClient(connection, fetcher).detail('team/repo', 1)
    expect(detail.changes.map(item => item.id)).toEqual([10, 11])
    expect(detail.comments.map(item => item.id)).toEqual([1, 2])
    expect(detail.timelineWarning).toBeUndefined()
    expect(detail.issue.assets).toEqual([{ id: 12, name: '记录.txt' }])
    expect(fetcher).toHaveBeenCalledTimes(6)
  })
  it.each([403, 404, 500])('时间线返回 %s 时保留详情和评论，恢复后清除提示', async status => {
    let failed = true
    const client = new GiteaClient(connection, vi.fn<typeof fetch>(async value => {
      const path = new URL(String(value)).pathname
      if (path.endsWith('/timeline')) return failed ? json({}, undefined, status) : json([event], 1)
      if (path.endsWith('/comments')) return json([{ ...event, body: '已有讨论' }], 1)
      return json(issue)
    }))
    const detail = await client.detail('team/repo', 1)
    expect(detail.comments[0].body).toBe('已有讨论')
    expect(detail.changes).toEqual([])
    expect(detail.timelineWarning).toBeTruthy()
    failed = false
    expect(await client.detail('team/repo', 1)).toMatchObject({ changes: [event], timelineWarning: undefined })
  })
  it('时间线中途分页失败不显示不完整历史', async () => {
    const client = new GiteaClient(connection, vi.fn<typeof fetch>(async value => {
      const url = new URL(String(value))
      if (url.pathname.endsWith('/timeline')) return url.searchParams.get('page') === '1' ? json([event], 2) : json({}, undefined, 500)
      return url.pathname.endsWith('/comments') ? json([]) : json(issue)
    }))
    expect(await client.detail('team/repo', 1)).toMatchObject({ issue, changes: [], timelineWarning: expect.any(String) })
  })
  it('取消详情请求不能被当作普通时间线故障吞掉', async () => {
    let finish!: (response: Response) => void
    const client = new GiteaClient(connection, vi.fn<typeof fetch>(async value => {
      if (String(value).includes('/timeline?')) return new Promise(resolve => { finish = resolve })
      return String(value).includes('/comments?') ? json([]) : json(issue)
    }))
    const pending = client.detail('team/repo', 1)
    const assertion = expect(pending).rejects.toMatchObject({ code: 'CANCELLED' })
    client.cancel(); finish(json([event], 1)); await assertion
  })
  it('区分添加、移除和更换，缺少已删除的项目时保留编号', () => {
    expect(changeText(event, [])).toContain(`添加里程碑「${milestone.title}」`)
    expect(changeText({ ...event, old_milestone: milestone, milestone: null }, [])).toContain('移除里程碑')
    expect(changeText({ ...event, old_milestone: milestone }, [])).toContain('更改为')
    expect(changeText({ ...event, type: 'project', project_id: project.id }, [project])).toContain(project.title)
    expect(changeText({ ...event, type: 'project', old_project_id: 99 }, [])).toContain('移出「项目 #99」')
    expect(changeText({ ...event, type: 'assignees', assignee: issue.user }, [])).toContain('指派负责人')
    expect(changeText({ ...event, type: 'assignees', removed_assignee: true }, [])).toContain('移除负责人「已删除用户」')
    expect(changeText({ ...event, type: 'label', body: '' }, [])).toBe('移除标签')
    expect(changeText({ ...event, type: 'label', body: '1' }, [])).toBe('添加标签')
    expect(changeText({ ...event, type: 'future_event' }, [])).toContain('future_event')
  })
  it('评论与事件按时间及编号稳定合并，保留原始文本', () => {
    const comment = { ...event, id: 11, user: issue.user, body: '<script>不执行</script>' }
    const entries = discussionTimeline([comment], [{ ...event, id: 12 }, event, { ...event, type: 'comment' }])
    expect(entries.map(item => [item.kind, item.record.id])).toEqual([['change', 10], ['comment', 11], ['change', 12]])
    expect(entries[1].record.body).toBe(comment.body)
    expect(relativeTime(event.created_at, Date.parse(event.created_at) + 3 * 3600000)).toBe('3 小时前')
  })
})
