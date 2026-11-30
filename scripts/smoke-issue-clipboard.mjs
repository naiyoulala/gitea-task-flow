import assert from 'node:assert/strict'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { resolve } from 'node:path'
import { _electron as electron } from 'playwright'
import electronPath from 'electron'
import { startMock } from './mcp-mock.mjs'

await mkdir('test-results', { recursive: true })
const directory = await mkdtemp(resolve('test-results/issue-clipboard-'))
const env = { ...process.env, TASKFLOW_USER_DATA: directory, TASKFLOW_TEST_HIDE: '1' }
delete env.ELECTRON_RUN_AS_NODE
delete env.ELECTRON_RENDERER_URL
const mock = await startMock()
let app
const link = mock.baseUrl + '/team/two/issues/1'
async function launchWorkspace() {
  app = await electron.launch({ executablePath: electronPath, args: ['.'], env })
  const main = await app.firstWindow()
  await main.getByRole('button', { name: '连接 Gitea 仓库', exact: true }).waitFor()
  // Drive the desktop poller without accessing or overwriting the user's clipboard.
  await app.evaluate(({ clipboard }, initialText) => {
    const state = globalThis.testClipboard = { text: initialText, reads: 0 }
    clipboard.readText = async () => { state.reads++; state.onRead?.(); return state.text }
    clipboard.writeText = async text => { state.text = text }
  }, link)
  const repos = ['team/one', 'team/two']
  const result = await main.evaluate(input => window.taskflow.connect(input), {
    baseUrl: mock.baseUrl, username: mock.user.login, password: mock.password, remember: false,
    repository: repos[0], selectedRepositories: repos
  })
  assert.equal(result.ok, true)
  await main.reload()
  await main.locator('.tree-node.issue').first().click()
  return main
}
async function sample(text) {
  await app.evaluate((_, value) => new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('等待剪贴板读取超时')), 10000)
    const state = globalThis.testClipboard
    state.text = value
    state.onRead = () => { clearTimeout(timeout); delete state.onRead; resolve() }
  }), text)
}
async function checkStopped() {
  const reads = await app.evaluate((_, value) => {
    globalThis.testClipboard.text = value
    return globalThis.testClipboard.reads
  }, link)
  await new Promise(resolve => setTimeout(resolve, 1100))
  assert.equal(await app.evaluate(() => globalThis.testClipboard.reads), reads)
}
try {
  let main = await launchWorkspace()
  const toggle = () => main.getByRole('switch', { name: '剪贴板监测', exact: true })
  const clickToggle = () => main.locator('.el-switch').filter({ has: toggle() }).click()
  const settings = () => main.getByRole('button', { name: '连接设置', exact: true }).click()
  const done = () => main.getByRole('button', { name: '完成', exact: true }).click()
  await settings()
  assert.equal(await toggle().isChecked(), true)
  await sample(link + '#queued')
  await sample('')
  await clickToggle()
  await done()
  await checkStopped()
  assert.equal(await main.getByRole('tab').count(), 0)

  await app.close()
  main = await launchWorkspace()
  await settings()
  assert.equal(await toggle().isChecked(), false)
  await checkStopped()
  assert.equal(await app.evaluate(() => globalThis.testClipboard.reads), 0)
  await clickToggle()
  await done()
  await sample(link)
  assert.equal(await main.getByRole('tab').count(), 0)
  const draft = main.locator('.comment-editor .ProseMirror')
  await draft.fill('主窗口草稿')
  await main.evaluate(url => window.taskflow.copyIssueLink(url), link)
  await sample(link)
  await sample(mock.baseUrl + '/team/hidden/issues/1')
  assert.equal(await main.getByRole('tab').count(), 0)
  await main.getByRole('button', { name: '数据看板', exact: true }).click()
  await sample(link)
  const heading = main.getByRole('heading', { name: 'two 初始事项', exact: true })
  await heading.waitFor()
  const issueTab = main.getByRole('tab', { name: '#1 two 初始事项', exact: true })
  assert.equal(await issueTab.getAttribute('aria-selected'), 'true')
  const native = await app.browserWindow(main)
  assert.equal(await native.evaluate(view => view.isVisible()), true)
  await main.getByRole('tab', { name: '预览', exact: true }).click()
  await draft.getByText('主窗口草稿').waitFor()
  await native.evaluate(view => view.minimize())
  await sample('')
  assert.equal(await native.evaluate(view => view.isMinimized()), true)
  await sample(link)
  await heading.waitFor()
  assert.equal(await native.evaluate(view => view.isVisible() && !view.isMinimized()), true)
  assert.equal(app.windows().length, 1)
  assert.equal(await main.getByRole('tab').count(), 2)
  const search = main.getByRole('textbox', { name: '搜索工作内容', exact: true })
  await search.fill(link + '/?from=chat#issuecomment-1')
  await main.locator('.tree-node.issue[data-repo="team/one"]').waitFor({ state: 'detached' })
  assert.equal(await main.locator('.tree-node.issue[data-repo="team/two"]').count(), 1)
  await search.fill('')
  await main.locator('.tree-node.issue[data-repo="team/one"]').waitFor()
  await main.getByRole('button', { name: '编辑标题', exact: true }).click()
  const editor = main.getByRole('region', { name: /编辑工作内容/ })
  const title = editor.locator('input').first()
  await title.fill('尚在编辑的标题')
  await sample(mock.baseUrl + '/team/one/issues/1')
  await sample('')
  assert.equal(await title.inputValue(), '尚在编辑的标题')
  assert.equal(await main.getByRole('tab').count(), 2)
  await editor.getByRole('button', { name: '取消', exact: true }).click()
  await main.getByRole('tab', { name: '#1 one 初始事项', exact: true }).waitFor()
  console.log('已验证剪贴板监测默认开启、关闭后停止读取、重启保留设置、重新开启后处理新链接，以及标签页和搜索行为')
} finally {
  if (app) {
    await app.evaluate(({ BrowserWindow }) => { for (const view of BrowserWindow.getAllWindows()) view.destroy() }).catch(() => {})
    await app.close()
  }
  await mock.close()
}
