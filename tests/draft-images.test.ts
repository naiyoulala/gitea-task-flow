import { expect, it, vi } from 'vitest'
import { DraftImages } from '../src/renderer/src/draftImages'
const image = { name: 'clipboard.png', mimeType: 'image/png', base64: 'aW1hZ2U=' }
const attachment = { id: 1, uuid: 'id', name: image.name, size: 5, browser_download_url: 'http://gitea.test/attachments/id' }
it('新建正文不携带本地图片占位符或字节，删除的图片不上传', async () => {
  const images = new DraftImages(), first = images.add(image), removed = images.add(image)
  let body = `前缀${first}后缀`
  expect(images.count(body)).toBe(1)
  expect(images.withoutPending(body)).toBe('前缀\n\n后缀')
  const send = vi.fn().mockResolvedValue(attachment)
  await images.upload(() => body, value => { body = value }, send)
  expect(send).toHaveBeenCalledTimes(1)
  expect(body).toContain(attachment.browser_download_url)
  expect(body).not.toContain('taskflow-image:')
  expect(body).not.toContain(image.base64)
  expect(removed).toContain('taskflow-image:')
})
it('多图上传中断保留剩余草稿，手动继续不重复上传成功图片', async () => {
  const images = new DraftImages()
  let body = images.add(image) + images.add({ ...image, name: 'second.png' })
  const send = vi.fn().mockResolvedValueOnce(attachment).mockRejectedValueOnce(new Error('没有权限')).mockResolvedValueOnce({ ...attachment, browser_download_url: 'http://gitea.test/attachments/second' })
  await expect(images.upload(() => body, value => { body = value }, send)).rejects.toThrow('没有权限')
  expect(images.count(body)).toBe(1)
  expect(body).toContain(attachment.browser_download_url)
  expect(send).toHaveBeenCalledTimes(2)
  await images.upload(() => body, value => { body = value }, send)
  expect(send).toHaveBeenCalledTimes(3)
  expect(images.count(body)).toBe(0)
})
it('从冲突草稿恢复占位符时复用已上传链接', async () => {
  const images = new DraftImages(), draft = images.add(image)
  let body = draft
  const send = vi.fn().mockResolvedValue(attachment)
  await images.upload(() => body, value => { body = value }, send)
  body = draft
  await images.upload(() => body, value => { body = value }, send)
  expect(send).toHaveBeenCalledTimes(1)
  expect(body).toContain(attachment.browser_download_url)
  images.clear()
  expect(images.count(draft)).toBe(0)
})
it('混合图片和普通附件保留各自 Markdown，失败后复用已上传文件', async () => {
  const drafts = new DraftImages()
  let body = drafts.add({ ...image, name: '文档[1].pdf', mimeType: 'application/pdf' }) + drafts.add(image)
  expect(body).toMatch(/^\n\[文档_1_.pdf\]/)
  expect(body).toContain('![clipboard.png]')
  expect(drafts.withoutPending(body).trim()).toBe('')
  const send = vi.fn().mockResolvedValueOnce(attachment).mockRejectedValueOnce(new Error('上传失败')).mockResolvedValueOnce({ ...attachment, browser_download_url: 'http://gitea.test/attachments/second' })
  await expect(drafts.upload(() => body, value => { body = value }, send)).rejects.toThrow('上传失败')
  expect(drafts.count(body)).toBe(1)
  await drafts.upload(() => body, value => { body = value }, send)
  expect(send).toHaveBeenCalledTimes(3)
  expect(body).not.toContain('taskflow-image:')
  expect(body).toContain('[文档_1_.pdf](<http://gitea.test/attachments/id>)')
})
