import { _electron as electron } from 'playwright'
import electronPath from 'electron'
import { readFile, mkdir, mkdtemp } from 'node:fs/promises'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'

await mkdir('test-results', { recursive: true })
const userData = await mkdtemp(resolve('test-results/copy-session-'))
const env = { ...process.env, TASKFLOW_USER_DATA: userData, TASKFLOW_TEST_HIDE: '1' }
delete env.ELECTRON_RUN_AS_NODE; delete env.ELECTRON_RENDERER_URL
let application
try {
  const built = process.argv[2] === '--built'
  const executablePath = built ? electronPath : resolve(process.argv[2] || 'release/win-unpacked/Gitea工作管理.exe')
  application = await electron.launch({ executablePath, args: built ? ['.'] : [], env })
  const page = await application.firstWindow()
  await page.getByRole('button', { name: '连接 Gitea 仓库', exact: true }).waitFor()
  assert.equal(await page.title(), 'Gitea工作管理')
  assert.equal(await application.evaluate(({ app }) => app.getName()), 'Gitea工作管理')
  await application.evaluate(async ({ Menu, clipboard, ClipboardItem }) => {
    const saved = []
    for (const item of await clipboard.read()) {
      const formats = {}
      for (const type of item.types) formats[type] = await item.getType(type)
      if (item.types.length) saved.push(new ClipboardItem(formats))
    }
    globalThis.savedClipboard = saved
    Menu.prototype.popup = function () { globalThis.copyTestMenu = this }
  })
  async function expectClipboardText(expected) {
    for (let attempt = 0; attempt < 30; attempt++) {
      // Keep the user's system clipboard contents out of assertion output.
      if (await application.evaluate(async ({ clipboard }, text) => (await clipboard.readText()) === text, expected)) return
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    assert.fail('系统剪贴板未出现预期的测试文本')
  }
  // Exercise the real button with browser clipboard denied, as in the packaged app.
  const issueUrl = 'http://example.test/team/demo/issues/879'
  await page.evaluate(url => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: async () => { throw new Error('Browser clipboard denied') }
    } })
    const store = document.querySelector('#app').__vue_app__.config.globalProperties.$pinia._s.get('workspace')
    store.user = { id: 1, login: 'tester' }
    store.issue = { id: 879, number: 879, title: '复制链接测试', body: '', state: 'open',
      project_id: 0, milestone: null, assignees: [], labels: [], user: store.user,
      created_at: '2026-11-11T00:00:00Z', updated_at: '2026-11-11T00:00:00Z',
      html_url: url, comments: 0 }
  }, issueUrl)
  await page.getByRole('button', { name: '复制 Gitea 链接地址', exact: true }).click()
  await page.getByText('Gitea 链接已复制', { exact: true }).waitFor()
  await expectClipboardText(issueUrl)
  const invalid = await page.evaluate(() => window.taskflow.copyIssueLink('javascript:alert(1)'))
  assert.equal(invalid.ok, false)
  await expectClipboardText(issueUrl)
  const png = await readFile('src/renderer/public/icon.png')
  await page.evaluate(src => {
    const box = document.createElement('div')
    box.style.cssText = 'position:fixed;inset:100px;z-index:9999;background:white;color:black;padding:20px'
    box.innerHTML = '<p id="copy-text">复制测试：工作内容</p><img id="copy-image" width="100" height="100"><textarea id="copy-input">输入框复制测试</textarea>'
    document.body.append(box); box.querySelector('img').src = src
    const range = document.createRange(); range.selectNodeContents(box.querySelector('p'))
    getSelection().removeAllRanges(); getSelection().addRange(range)
  }, `data:image/png;base64,${png.toString('base64')}`)
  await page.locator('#copy-text').click({ button: 'right' })
  const activate = async label => application.evaluate(({ BrowserWindow }, text) => {
    const item = globalThis.copyTestMenu?.items.find(item => item.label === text)
    if (!item?.enabled) throw new Error(`Missing enabled menu item: ${text}`)
    item.click(undefined, BrowserWindow.getAllWindows()[0], {})
    globalThis.copyTestMenu = undefined
  }, label)
  await activate('复制')
  await expectClipboardText('复制测试：工作内容')
  await page.evaluate(() => getSelection().removeAllRanges())
  await page.waitForFunction(() => document.querySelector('#copy-image').naturalWidth > 0)
  await page.locator('#copy-image').click({ button: 'right' })
  await activate('复制图片')
  for (let i = 0; i < 20; i++) {
    if (await application.evaluate(({ clipboard }) => clipboard.has('image/png'))) break
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  assert.equal(await application.evaluate(({ clipboard }) => clipboard.has('image/png')), true)
  await page.locator('#copy-input').evaluate(input => { input.focus(); input.select() })
  await page.locator('#copy-input').click({ button: 'right' })
  await activate('复制')
  await expectClipboardText('输入框复制测试')
  console.log(JSON.stringify({ packaged: !built, issueLinkButtonCopy: true, invalidLinkRejected: true, selectedTextCopy: true, imageCopy: true, inputCopy: true }))
} finally {
  if (application) {
    await application.evaluate(async ({ clipboard }) => {
      if (globalThis.savedClipboard) {
        clipboard.clear()
        if (globalThis.savedClipboard.length) await clipboard.write(globalThis.savedClipboard)
      }
    }).catch(() => {})
    await application.close()
  }
}
