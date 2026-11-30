import assert from 'node:assert/strict'
import { writeZip } from 'pptx-browser/zip-writer'
import * as XLSX from 'xlsx'

const filename = '第一批割接清单-衢州&第二批割接清单-金华.xlsx'
const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
function workbook(type, value) {
  const book = XLSX.utils.book_new()
  for (const [name, cell] of [['衢州', '第一批'], ['金华', value]]) {
    const sheet = XLSX.utils.aoa_to_sheet([[cell]])
    XLSX.utils.sheet_add_aoa(sheet, [['站点核验 ' + name]], { origin: 'AZ180' })
    XLSX.utils.book_append_sheet(book, sheet, name)
  }
  return XLSX.write(book, { type: 'buffer', bookType: type })
}
function pdf() {
  const stream = 'BT /F1 12 Tf 20 100 Td (SearchPageTwo) Tj ET'
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Count 2 /Kids [3 0 R 4 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << >> >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`]
  let file = '%PDF-1.4\n'
  const offsets = ['0000000000 65535 f ']
  objects.forEach((object, i) => {
    offsets.push(String(file.length).padStart(10, '0') + ' 00000 n ')
    file += `${i + 1} 0 obj\n${object}\nendobj\n`
  })
  return Buffer.from(file + `xref\n0 ${offsets.length}\n${offsets.join('\n')}\ntrailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${file.length}\n%%EOF`)
}

export async function checkAttachmentPreview({ page, application, base, issue, secondIssue, imageFiles, comments, chooseTheme, screenshot, downloadFromMenu, verifySave }) {
  let id = 200
  function attach(name, bytes, repo = 'team/web') {
    const uuid = 'be200000-0000-4000-8000-' + String(++id).padStart(12, '0')
    const attachment = { id, uuid, name, size: bytes.length, browser_download_url: new URL('/attachments/' + uuid, base).href }
    const file = { attachment, bytes, repo, type: 'application/octet-stream', number: 1 }
    imageFiles.set(uuid, file)
    return file
  }
  const excel = attach(filename, workbook('xlsx', '金华核对完成'))
  const second = attach(filename, workbook('xlsx', '第二仓库清单'), 'team/other')
  secondIssue.assets = [second.attachment]
  attach('旧表.xls', workbook('biff8', '旧表核对完成'))
  const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64')
  attach('说明.docx', await writeZip({
    '_rels/.rels': `<Relationships><Relationship Id="doc" Type="${rel}/officeDocument" Target="word/document.xml"/></Relationships>`,
    '[Content_Types].xml': '<Types><Default Extension="gif" ContentType="image/gif"/></Types>',
    'word/_rels/document.xml.rels': `<Relationships><Relationship Id="image1" Type="${rel}/image" Target="media/image.gif"/></Relationships>`,
    'word/media/image.gif': gif,
    'word/document.xml': `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="${rel}" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
      <w:body><w:p><w:r><w:t>工作说明样本</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>表格内容</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
      <w:p><w:r><w:drawing><wp:inline><wp:extent cx="95250" cy="95250"/><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="image1"/></pic:blipFill><pic:spPr><a:xfrm><a:ext cx="95250" cy="95250"/></a:xfrm></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p><w:sectPr/></w:body></w:document>`
  }))
  const slideXml = '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree/></p:cSld></p:sld>'
  attach('演示.pptx', await writeZip({
    'ppt/presentation.xml': `<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="${rel}"><p:sldIdLst><p:sldId r:id="s1"/><p:sldId r:id="s2"/></p:sldIdLst></p:presentation>`,
    'ppt/_rels/presentation.xml.rels': '<Relationships>' + [1, 2].map(i => `<Relationship Id="s${i}" Type="${rel}/slide" Target="slides/slide${i}.xml"/>`).join('') + '</Relationships>',
    'ppt/slides/slide1.xml': slideXml, 'ppt/slides/slide2.xml': slideXml.replace('<p:spTree/>',
      '<p:spTree xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:sp><p:nvSpPr><p:cNvPr id="1" name="标题"/></p:nvSpPr><p:txBody><a:p><a:r><a:t>SearchPageTwo</a:t></a:r></a:p></p:txBody></p:sp></p:spTree>')
  }))
  attach('文档.pdf', pdf())
  const htmlSource = '<h1>源码示例</h1>\n<script>document.title = "代码示例"</script>'
  attach('页面.HTML', Buffer.from(htmlSource))
  const sql = 'SELECT person_id FROM people WHERE active = 1'
  const diagram = 'sequenceDiagram\n  participant A as 调度器\n  participant B as 数据库\n  A->>B: 查询'
  const fence = (language, code) => ['```' + language, code, '```'].join('\n')
  const illustration = attach('图片.gif', gif).attachment
  attach('流程.MD', Buffer.from(['# 调度说明', '|名称|状态|\n|---|---|\n|任务|就绪|', fence('sql', sql), fence('mermaid', diagram),
    `![文档插图](/attachments/${illustration.uuid})`, fence('mermaid', 'sequenceDiagram\n  A->>')].join('\n\n')))
  attach('调度.mmd', Buffer.from(diagram))
  attach('记录.txt', Buffer.from([0xd6, 0xd0, 0xce, 0xc4]))
  attach('运行记录.txt', Buffer.from('节点[01]\n'.repeat(70000)))
  attach('清单.csv', Buffer.from('\ufeff编号,区域,备注\r\n001,金华,"带,逗号与""引号""\n换行"\r\n=1+1,衢州,'))
  for (const [ext, data] of await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    return ['png', 'jpeg', 'webp'].map(ext => [ext, canvas.toDataURL('image/' + ext).split(',')[1]])
  })) attach('图片.' + ext, Buffer.from(data, 'base64'))
  const bmp = Buffer.alloc(58)
  bmp.write('BM'); bmp.writeUInt32LE(58, 2); bmp.writeUInt32LE(54, 10); bmp.writeUInt32LE(40, 14)
  bmp.writeUInt32LE(1, 18); bmp.writeUInt32LE(1, 22); bmp.writeUInt16LE(1, 26); bmp.writeUInt16LE(24, 28)
  attach('图片.bmp', bmp)
  attach('旧文档.doc', Buffer.from('test'))
  attach('旧演示.ppt', Buffer.from('test'))
  const broken = attach('损坏.pdf', Buffer.from('invalid'))
  issue.html_url = base + '1'
  issue.body = [`[正文清单](${excel.attachment.browser_download_url})`, fence('sql', sql), fence('', diagram)].join('\n\n')
  comments.push({ id: 208, body: [`[评论清单](${excel.attachment.browser_download_url})`, fence('', sql), fence('mermaid', diagram)].join('\n\n'), user: issue.user, created_at: issue.created_at, updated_at: issue.updated_at })

  const list = page.getByRole('list', { name: '正文附件' })
  const panel = page.locator('.file-preview:visible')
  const search = panel.getByRole('searchbox', { name: '搜索附件内容' })
  async function find(term, count = '1 / 1') {
    await search.fill(term)
    await panel.getByRole('search').getByText(count, { exact: true }).waitFor()
  }
  async function checkSheetCell(value) {
    const cell = panel.getByRole('cell', { name: value, exact: true })
    await cell.waitFor()
    assert.equal(await cell.evaluate(el => getComputedStyle(el).fontSize), '13px')
  }
  const row = repo => page.locator(`.tree-node.issue[data-issue-number="1"][data-repo="${repo}"]`)
  const fileLink = name => list.getByRole('link', { name, exact: true })
  async function preview(link) {
    await link.hover()
    await link.locator('..').getByRole('button', { name: '预览', exact: true }).click()
    await panel.waitFor()
  }
  const close = name => page.getByRole('button', { name: '关闭标签 ' + name, exact: true }).click()
  await row('team/web').click()
  async function checkDiagram(scope) {
    const image = scope.getByRole('img', { name: 'Mermaid 图表' })
    await image.waitFor()
    const svg = await image.evaluate(async img => {
      await img.decode()
      if (img.naturalWidth <= 0 || img.naturalHeight <= 0) throw new Error('图表为空')
      return decodeURIComponent(img.src.slice(img.src.indexOf(',') + 1))
    })
    assert.match(svg, /调度器/)
  }
  async function checkCode(scope) {
    const token = scope.locator('.hljs-keyword').filter({ hasText: /^SELECT$/i }).first()
    await token.waitFor()
    assert.ok(await token.evaluate(el => {
      const style = getComputedStyle(el)
      return style.fontFamily.includes('monospace') && style.color !== getComputedStyle(el.closest('pre')).color
    }))
  }
  const body = page.locator('.detail-scroll > .markdown')
  const comment = page.locator('.comment-content .markdown').filter({ has: page.getByRole('link', { name: '评论清单' }) })
  for (const area of [body, comment]) { await checkCode(area); await checkDiagram(area) }
  await fileLink('流程.MD').click()
  await panel.getByRole('heading', { name: '调度说明' }).waitFor()
  await panel.getByRole('cell', { name: '就绪' }).waitFor()
  await checkCode(panel)
  await checkDiagram(panel)
  await find('select person_id')
  assert.equal(await page.evaluate(() => [...CSS.highlights.get('attachment-match')][0].toString()), 'SELECT person_id')
  await search.press('Escape')
  await panel.locator('img[alt="文档插图"][src^="data:image/gif"]').waitFor({ state: 'attached' })
  await chooseTheme('亮色')
  await checkCode(panel)
  await checkDiagram(panel)
  await screenshot('markdown-attachment-preview.png')
  await panel.getByText('Mermaid 图表语法有误，以下为源代码。').waitFor()
  await close('流程.MD')
  await fileLink('调度.mmd').click()
  await checkDiagram(panel)
  await close('调度.mmd')
  await page.locator('.comment-editor .ProseMirror').fill('未发表的草稿')
  const inline = page.getByRole('link', { name: '正文清单' })
  await inline.focus()
  assert.equal(await fileLink(filename).count(), 0)
  const scroll = await page.locator('.detail-scroll').evaluate(el => el.scrollTop)
  await page.keyboard.press('Enter')
  await panel.getByRole('tab', { name: '金华' }).click()
  await checkSheetCell('金华核对完成')
  await page.keyboard.press('Control+f')
  assert.ok(await search.evaluate(el => el === document.activeElement))
  await find('站点核验', '1 / 2')
  await panel.locator('td.found-cell').getByText('站点核验 衢州', { exact: true }).waitFor()
  await search.press('Enter')
  await panel.locator('td.found-cell').getByText('站点核验 金华', { exact: true }).waitFor()
  await screenshot('spreadsheet-attachment-search.png')
  const offset = await panel.locator('.sheet-viewport').evaluate(el => [el.scrollLeft, el.scrollTop])
  assert.ok(offset.every(n => n > 0))
  await search.press('Shift+Enter')
  await panel.locator('td.found-cell').getByText('站点核验 衢州', { exact: true }).waitFor()
  await find('不存在的站点', '无匹配')
  await find('金华核对完成')
  await search.press('Escape')
  await page.getByRole('tab', { name: '预览', exact: true }).click()
  await page.waitForFunction(value => Math.abs((document.querySelector('.detail-scroll')?.scrollTop ?? -1000) - value) <= 1, scroll)
  await inline.click()
  await panel.getByText('金华核对完成').waitFor()
  assert.equal(await page.getByRole('tab', { name: filename, exact: true }).count(), 1)
  await close(filename)
  await page.locator('.comment-editor .ProseMirror').getByText('未发表的草稿').waitFor()
  await page.locator('.comment-editor .ProseMirror').fill('')
  await page.getByRole('link', { name: '评论清单' }).click()
  await panel.getByRole('tab', { name: '衢州' }).waitFor()
  await row('team/other').click()
  await preview(fileLink(filename))
  await panel.getByRole('tab', { name: '金华' }).click()
  await panel.getByText('第二仓库清单').waitFor()
  assert.equal(await page.getByRole('tab', { name: filename, exact: true }).count(), 2)
  await page.getByRole('button', { name: '关闭标签 ' + filename }).last().click()
  await page.getByRole('heading', { name: secondIssue.title }).waitFor()
  await page.getByRole('tab', { name: filename, exact: true }).click()
  await close(filename)
  await page.getByRole('heading', { name: issue.title }).waitFor()
  for (const [name, expected] of [['记录.txt', '中文'], ['页面.HTML', htmlSource]]) {
    await fileLink(name).click()
    const source = panel.locator('pre')
    await source.waitFor()
    assert.equal(await source.textContent(), expected)
    if (name === '页面.HTML') await source.locator('.hljs-tag').first().waitFor()
    assert.equal(await source.locator('h1,script').count(), 0)
    await close(name)
  }
  await fileLink('清单.csv').click()
  await checkSheetCell('001')
  await find('带,逗号')
  await panel.locator('td.found-cell').waitFor()
  assert.equal(await panel.getByRole('cell', { name: /带,逗号/ }).textContent(), '带,逗号与"引号"\n换行')
  await panel.getByRole('cell', { name: '=1+1', exact: true }).waitFor()
  await close('清单.csv')
  await fileLink('运行记录.txt').click()
  await find('[01]', '1 / 70000')
  await search.press('Shift+Enter')
  await panel.getByRole('search').getByText('70000 / 70000', { exact: true }).waitFor()
  assert.ok(await panel.locator('.source-view').evaluate(el => el.scrollTop + el.clientHeight >= el.scrollHeight - 20))
  await close('运行记录.txt')
  await preview(fileLink('旧表.xls'))
  await panel.getByRole('tab', { name: '金华' }).click()
  await checkSheetCell('旧表核对完成')
  await close('旧表.xls')
  await preview(fileLink('说明.docx'))
  await panel.getByRole('status').waitFor({ state: 'hidden' })
  assert.deepEqual(await panel.locator('.el-alert').allTextContents(), [])
  await panel.frameLocator('iframe').getByText('表格内容').waitFor()
  await find('表格内容')
  await panel.frameLocator('iframe').locator('p:target').getByText('表格内容', { exact: true }).first().waitFor()
  assert.equal(await panel.frameLocator('iframe').locator('img').evaluate(img => img.naturalWidth), 1)
  await close('说明.docx')
  for (const name of ['演示.pptx', '文档.pdf']) {
    await preview(fileLink(name))
    await panel.getByRole('status').waitFor({ state: 'hidden' })
    assert.deepEqual(await panel.locator('.el-alert').allTextContents(), [])
    await panel.locator('canvas').waitFor()
    await panel.getByRole('button', { name: '下一页' }).click()
    await panel.getByText('2 / 2', { exact: true }).waitFor()
    await panel.getByRole('button', { name: '上一页' }).click()
    await panel.getByText('1 / 2', { exact: true }).waitFor()
    await find('searchpagetwo')
    await panel.getByText('2 / 2', { exact: true }).waitFor()
    await panel.getByText('第 2 页 · SearchPageTwo', { exact: true }).waitFor()
    await close(name)
  }
  for (const ext of ['png', 'jpeg', 'gif', 'webp', 'bmp']) {
    await preview(fileLink('图片.' + ext))
    await page.waitForFunction(() => document.querySelector('.image-view img')?.naturalWidth > 0)
    await panel.getByRole('button', { name: '原始尺寸' }).click()
    await panel.getByRole('button', { name: '适应窗口' }).waitFor()
    await close('图片.' + ext)
  }
  for (const name of ['旧文档.doc', '旧演示.ppt']) {
    const link = fileLink(name)
    await link.hover()
    assert.equal(await link.locator('..').getByRole('button', { name: '预览' }).count(), 0)
    await link.locator('..').getByRole('button', { name: '下载' }).waitFor()
  }
  await preview(fileLink(broken.attachment.name))
  await panel.getByText('文件内容与附件格式不符，无法预览。').waitFor()
  await close(broken.attachment.name)
  if (application) {
    await application.evaluate(({ dialog }) => {
      dialog.showSaveDialog = async (_sender, options) => { globalThis.previewSaveName = options.defaultPath; return { canceled: true } }
    })
    await downloadFromMenu(inline)
    await application.evaluate(async () => {
      for (let i = 0; !globalThis.previewSaveName && i < 50; i++) await new Promise(resolve => setTimeout(resolve, 20))
    })
    assert.equal(await application.evaluate(() => globalThis.previewSaveName), filename)
  } else await verifySave(inline, filename, excel.bytes)
  // End the session while the authenticated download is in flight.
  const started = Promise.withResolvers(), release = Promise.withResolvers()
  broken.beforeSend = () => { started.resolve(); return release.promise }
  try {
    await preview(fileLink(broken.attachment.name))
    await started.promise
    await page.getByRole('button', { name: '连接设置' }).click()
    await page.getByRole('button', { name: '退出登录', exact: true }).click()
    await page.getByRole('button', { name: '连接 Gitea 仓库' }).waitFor()
  } finally { release.resolve() }
  assert.equal(await panel.count(), 0)
}
