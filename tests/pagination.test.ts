import { expect, it, vi } from 'vitest'
import { GiteaClient } from '../src/main/api'
import { connection } from './fixtures'
const pageData = (page: number) => [{ id: page * 2 - 1 }, { id: page * 2 }]
const response = (page: number, total = 12) => new Response(JSON.stringify(pageData(page)), { headers: { 'x-total-count': String(total) } })
it('服务端支持较大页长时，74 条记录只需一次列表请求', async () => {
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async url => {
    expect(new URL(String(url)).searchParams.get('limit')).toBe('100')
    return new Response(JSON.stringify(Array.from({ length: 74 }, (_, id) => ({ id }))), { headers: { 'x-total-count': '74' } })
  })
  expect(await new GiteaClient(connection, fetcher).list('/items')).toHaveLength(74)
  expect(fetcher).toHaveBeenCalledTimes(1)
})
it('按服务端实际页长最多并行四页，乱序响应仍按页码合并', async () => {
  const pending = new Map<number, (value: Response) => void>(), requested: number[] = []
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async url => {
    const page = Number(new URL(String(url)).searchParams.get('page')); requested.push(page)
    if (page === 1) return response(page)
    return new Promise(resolve => pending.set(page, resolve))
  })
  const result = new GiteaClient(connection, fetcher).list('/items')
  await vi.waitFor(() => expect(pending.size).toBe(4))
  expect(requested).toEqual([1, 2, 3, 4, 5])
  for (const page of [5, 3, 4, 2]) pending.get(page)!(response(page))
  await vi.waitFor(() => expect(pending.has(6)).toBe(true))
  pending.get(6)!(response(6))
  expect((await result).map(item => item.id)).toEqual(Array.from({ length: 12 }, (_, index) => index + 1))
})
it('并行批次失败不返回半份结果，也不发起后续批次', async () => {
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async url => {
    const page = Number(new URL(String(url)).searchParams.get('page'))
    return page === 2 ? new Response('{}', { status: 500 }) : response(page)
  })
  await expect(new GiteaClient(connection, fetcher).list('/items')).rejects.toMatchObject({ status: 500 })
  expect(fetcher).toHaveBeenCalledTimes(5)
})
it('取消后即使旧响应迟到也不能继续请求下一批', async () => {
  const pending: Array<() => void> = []
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async url => {
    const page = Number(new URL(String(url)).searchParams.get('page'))
    if (page === 1) return response(page)
    return new Promise(resolve => pending.push(() => resolve(response(page))))
  })
  const client = new GiteaClient(connection, fetcher), result = client.list('/items')
  const rejected = expect(result).rejects.toMatchObject({ code: 'CANCELLED' })
  await vi.waitFor(() => expect(pending.length).toBe(4))
  client.cancel(); pending.forEach(finish => finish())
  await rejected
  expect(fetcher).toHaveBeenCalledTimes(5)
})
it.each(['empty', 'duplicate', 'changed-count'])('拒绝不完整的并行分页结果：%s', async mode => {
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async url => {
    const page = Number(new URL(String(url)).searchParams.get('page'))
    if (page === 1) return response(page, 6)
    return new Response(JSON.stringify(mode === 'empty' ? [] : mode === 'duplicate' ? pageData(1) : pageData(page)), { headers: { 'x-total-count': mode === 'changed-count' ? '7' : '6' } })
  })
  await expect(new GiteaClient(connection, fetcher).list('/items')).rejects.toMatchObject({ code: 'PAGINATION' })
})
