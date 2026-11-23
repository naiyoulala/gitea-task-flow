import { expect, it } from 'vitest'
import { withoutAttachmentLinks } from '../src/renderer/src/attachmentLinks'

it('删除同一附件的行内和引用式链接，保留代码示例和其他站点的链接', () => {
  const base = 'https://git.example/org/repo/issues/10'
  const asset = { id: 1, uuid: 'abc', name: '图.png', size: 10, browser_download_url: 'https://git.example/attachments/abc' }
  const example = '[示例](/attachments/abc)'
  const other = '[另一站点](https://other.example/attachments/abc)'
  const body = ['正文 ![图](/attachments/abc)', '[下载][file]', '[file]: /attachments/abc', '`' + example + '`', other].join('\n\n')
  expect(withoutAttachmentLinks(body, [asset], base)).toBe(['正文 ', '', '', '`' + example + '`', other].join('\n\n'))
})
