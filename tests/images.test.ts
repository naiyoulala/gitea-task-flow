import { expect, it, vi } from 'vitest'
import { GiteaClient } from '../src/main/api'
import { connection } from './fixtures'

const base64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='
const upload = { name: 'clipboard.png', mimeType: 'image/png', base64 }
const uuid = '12345678-1234-1234-1234-123456789abc'
const attachment = { id: 1, uuid, name: 'clipboard.png', size: 68, browser_download_url: `http://gitea.test/attachments/${uuid}` }
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status })

it('图片上传使用 multipart 和主进程认证，返回附件链接', async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json(attachment, 201))
  expect(await new GiteaClient(connection, fetcher).uploadIssueImage('team/repo', 1, upload)).toEqual(attachment)
  const [url, options] = fetcher.mock.calls[0]
  expect(url).toBe('http://gitea.test/api/v1/repos/team/repo/issues/1/assets')
  expect(options?.method).toBe('POST')
  expect(options?.redirect).toBe('error')
  expect((options?.headers as Record<string, string>).Authorization).toMatch(/^Basic /)
  expect(options?.headers).not.toHaveProperty('Content-Type')
  const file = (options?.body as FormData).get('attachment') as File
  expect(file.type).toBe('image/png')
  expect(Buffer.from(await file.arrayBuffer()).toString('base64')).toBe(base64)
})
it('拒绝伪造图片，上传失败不自动重试', async () => {
  const fetcher = vi.fn<typeof fetch>()
  const client = new GiteaClient(connection, fetcher)
  await expect(client.uploadIssueImage('team/repo', 1, { ...upload, mimeType: 'image/svg+xml' })).rejects.toMatchObject({ code: 'VALIDATION' })
  await expect(client.uploadIssueImage('team/repo', 1, { ...upload, base64: Buffer.from('<script/>').toString('base64') })).rejects.toMatchObject({ code: 'VALIDATION' })
  expect(fetcher).not.toHaveBeenCalled()
  fetcher.mockResolvedValue(json({}, 413))
  await expect(client.uploadIssueImage('team/repo', 1, upload)).rejects.toMatchObject({ status: 413 })
  expect(fetcher).toHaveBeenCalledTimes(1)
})
it('评论附件仅上传到对应评论，拒绝跨工作内容或正文已变更的上传', async () => {
  const comment = { id: 45, body: '进展' }
  const page = (items: typeof comment[]) => new Response(JSON.stringify(items), { headers: { 'X-Total-Count': String(items.length) } })
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(page([comment]))
    .mockResolvedValueOnce(json(attachment, 201))
    .mockResolvedValueOnce(page([]))
    .mockResolvedValueOnce(page([{ ...comment, body: '已修改' }]))
  const client = new GiteaClient(connection, fetcher)
  expect(await client.uploadCommentAttachment('team/repo', 1, 45, comment.body, upload)).toEqual(attachment)
  await expect(client.uploadCommentAttachment('team/repo', 2, 45, comment.body, upload)).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(client.uploadCommentAttachment('team/repo', 1, 45, comment.body, upload)).rejects.toMatchObject({ code: 'CONFLICT' })
  const writes = fetcher.mock.calls.filter(([, options]) => options?.method === 'POST')
  expect(writes).toHaveLength(1)
  expect(writes[0][0]).toBe('http://gitea.test/api/v1/repos/team/repo/issues/comments/45/assets')
})
it('超过 10 MB 的图片可上传并通过归属校验后读取', async () => {
  const bytes = Buffer.alloc(13 * 1024 * 1024)
  Buffer.from(base64, 'base64').copy(bytes)
  const encoded = bytes.toString('base64')
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(json(attachment, 201))
    .mockResolvedValueOnce(json([attachment]))
    .mockResolvedValueOnce(new Response(bytes, { headers: { 'content-length': String(bytes.length) } }))
  const client = new GiteaClient(connection, fetcher)
  await client.uploadIssueImage('team/repo', 1, { ...upload, base64: encoded })
  const file = (fetcher.mock.calls[0][1]?.body as FormData).get('attachment') as File
  expect(file.size).toBe(bytes.length)
  expect(await client.issueImage('team/repo', 1, uuid)).toBe(`data:image/png;base64,${encoded}`)
})
it('下载前校验附件归属，仅向当前 Gitea 地址发送认证', async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json([attachment])).mockResolvedValueOnce(new Response(Buffer.from(base64, 'base64')))
  expect(await new GiteaClient(connection, fetcher).issueImage('team/repo', 1, uuid)).toBe(`data:image/png;base64,${base64}`)
  expect(fetcher.mock.calls[1][0]).toBe(attachment.browser_download_url)
  const denied = vi.fn<typeof fetch>().mockImplementation(async () => json([]))
  await expect(new GiteaClient(connection, denied).issueImage('team/repo', 1, uuid)).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect(denied).toHaveBeenCalledTimes(2)
  await expect(new GiteaClient(connection, denied).issueImage('team/repo', 1, '../secret')).rejects.toMatchObject({ code: 'VALIDATION' })
  expect(denied).toHaveBeenCalledTimes(2)
})
it('Gitea 评论附件不在正文附件列表时，通过当前工作内容的评论归属鉴权读取', async () => {
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(json([]))
    .mockResolvedValueOnce(new Response(JSON.stringify([{ id: 1, assets: [] }]), { headers: { 'x-total-count': '2' } }))
    .mockResolvedValueOnce(new Response(JSON.stringify([{ id: 2, assets: [attachment] }]), { headers: { 'x-total-count': '2' } }))
    .mockResolvedValueOnce(new Response(Buffer.from(base64, 'base64')))
  expect(await new GiteaClient(connection, fetcher).issueImage('team/repo', 1, uuid)).toBe(`data:image/png;base64,${base64}`)
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
    'http://gitea.test/api/v1/repos/team/repo/issues/1/assets',
    'http://gitea.test/api/v1/repos/team/repo/issues/1/comments?limit=100&page=1',
    'http://gitea.test/api/v1/repos/team/repo/issues/1/comments?limit=100&page=2',
    attachment.browser_download_url
  ])
  expect((fetcher.mock.calls[3][1]?.headers as Record<string, string>).Authorization).toMatch(/^Basic /)
})
it('评论正文中的链接不能冒充附件归属，其他工作内容或仓库的图片不得下载', async () => {
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async value => {
    const url = String(value)
    if (url.includes('/issues/1/assets')) return json([])
    if (url.includes('/issues/1/comments?')) return new Response(JSON.stringify([{ id: 1, body: `![image](${attachment.browser_download_url})`, assets: [] }]), { headers: { 'x-total-count': '1' } })
    throw new Error('不得访问其他工作内容或附件')
  })
  await expect(new GiteaClient(connection, fetcher).issueImage('team/other', 1, uuid)).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect(fetcher.mock.calls.every(([url]) => String(url).startsWith('http://gitea.test/api/v1/repos/team/other/issues/1/'))).toBe(true)
})
it('评论附件列表加载失败时不绕过归属检查下载图片', async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json([])).mockResolvedValueOnce(json({}, 403))
  await expect(new GiteaClient(connection, fetcher).issueImage('team/repo', 1, uuid)).rejects.toMatchObject({ status: 403 })
  expect(fetcher).toHaveBeenCalledTimes(2)
})
it('不接受跨域上传链接或伪装的图片下载内容', async () => {
  const foreign = vi.fn<typeof fetch>().mockResolvedValue(json({ ...attachment, browser_download_url: `https://other.test/attachments/${uuid}` }, 201))
  await expect(new GiteaClient(connection, foreign).uploadIssueImage('team/repo', 1, upload)).rejects.toMatchObject({ code: 'FORMAT' })
  const invalid = vi.fn<typeof fetch>().mockResolvedValueOnce(json([attachment])).mockResolvedValueOnce(new Response('<html>login</html>'))
  await expect(new GiteaClient(connection, invalid).issueImage('team/repo', 1, uuid)).rejects.toMatchObject({ code: 'FORMAT' })
})

it('普通附件保留文件名和字节，支持空文件及未知 MIME', async () => {
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => json(attachment, 201))
  const client = new GiteaClient(connection, fetcher)
  for (const [name, mimeType, content] of [
    ['需求说明.pdf', 'application/pdf', '%PDF-1.7'],
    ['报告.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'PK-docx'],
    ['数据.zip', 'application/zip', 'PK-zip'],
    ['空文件.txt', '', '']
  ]) {
    await client.uploadIssueAttachment('team/repo', 1, { name, mimeType, base64: Buffer.from(content).toString('base64') })
    const file = (fetcher.mock.calls.at(-1)![1]?.body as FormData).get('attachment') as File
    expect(file.name).toBe(name)
    expect(await file.text()).toBe(content)
    expect(file.type).toBe(mimeType || 'application/octet-stream')
  }
})
it('附件拒绝无效 base64 和伪造图片，不自动重试服务端拒绝', async () => {
  const fetcher = vi.fn<typeof fetch>()
  const client = new GiteaClient(connection, fetcher)
  const file = { name: '文档.pdf', mimeType: 'application/pdf', base64: 'YQ==' }
  await expect(client.uploadIssueAttachment('team/repo', 1, { ...file, base64: '!' })).rejects.toMatchObject({ code: 'VALIDATION' })
  await expect(client.uploadIssueAttachment('team/repo', 1, { ...file, mimeType: 'image/png' })).rejects.toMatchObject({ code: 'VALIDATION' })
  expect(fetcher).not.toHaveBeenCalled()
  fetcher.mockResolvedValue(json({}, 413))
  await expect(client.uploadIssueAttachment('team/repo', 1, file)).rejects.toMatchObject({ status: 413 })
  expect(fetcher).toHaveBeenCalledTimes(1)
})
