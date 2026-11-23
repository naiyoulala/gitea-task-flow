import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { _electron as electron } from 'playwright'
import electronPath from 'electron'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { startMock } from './mcp-mock.mjs'
import { captureElectronWindow } from './electron-screenshot.mjs'

const root = resolve('test-results')
await mkdir(root, { recursive: true })
const directory = await mkdtemp(join(root, 'mcp-'))
if (process.argv.includes('--loopback')) await writeFile(join(directory, 'mcp.json'), JSON.stringify({ address: '127.0.0.1' }))
const mock = await startMock()
const repo = 'team/one', second = 'team/two'
const secondStore = mock.stores.get(second)
const referenceProject = { id: 8, title: '协作项目', is_closed: false, description: '' }
const referenceMilestone = { id: 9, title: '第一周', state: 'open', due_on: null, description: '' }
secondStore.projects.push(referenceProject)
secondStore.milestones.push(referenceMilestone)
Object.assign(secondStore.issues[0], { project_id: referenceProject.id, milestone: referenceMilestone })
const env = { ...process.env, TASKFLOW_USER_DATA: directory, TASKFLOW_TEST_HIDE: '1' }
delete env.ELECTRON_RUN_AS_NODE
let app, page, client, endpoint, key, blocker
async function launch() {
  app = await electron.launch({ executablePath: electronPath, args: [process.env.TASKFLOW_SMOKE_ENTRY || '.'], env })
  page = await app.firstWindow()
  await page.waitForFunction(() => !!window.taskflow?.mcp)
  await app.evaluate(({ dialog, clipboard }) => {
    dialog.showMessageBoxSync = () => 1
    // Exercise the actual button and IPC without touching the user's clipboard.
    clipboard.writeText = text => { globalThis.copiedMcpConfig = text }
  })
}
async function status() { return page.evaluate(async () => (await window.taskflow.mcp.status()).data) }
async function login(username = 'tester') {
  const result = await page.evaluate(input => window.taskflow.connect(input), { baseUrl: mock.baseUrl, username, password: mock.password, repository: repo, selectedRepositories: [repo, second], remember: false })
  assert.equal(result.ok, true)
  await page.reload()
  await page.locator('.tree-node.issue').first().waitFor()
}
async function mint() {
  await page.getByRole('button', { name: '连接设置' }).click()
  await page.locator('summary').filter({ hasText: 'MCP 服务' }).click()
  const section = page.locator('.settings-sidebar .mcp-settings')
  await section.locator('.el-select__wrapper').click()
  await page.getByRole('option', { name: /本机回环.*127\.0\.0\.1/ }).waitFor()
  await section.locator('.el-select__wrapper').click()
  await page.getByRole('option', { name: /本机回环.*127\.0\.0\.1/ }).waitFor({ state: 'hidden' })
  const portInput = section.getByRole('spinbutton', { name: '监听端口' })
  assert.equal(await portInput.inputValue(), '61133')
  const previousEndpoint = endpoint
  const reservation = createServer()
  await new Promise(resolve => reservation.listen(0, new URL(endpoint).hostname, resolve))
  const port = reservation.address().port
  await new Promise(resolve => reservation.close(resolve))
  await portInput.fill(String(port))
  await portInput.press('Tab')
  const url = new URL(endpoint)
  url.port = String(port)
  endpoint = url.href
  await section.getByText(endpoint, { exact: true }).waitFor()
  assert.equal(await probe(), 401)
  await assert.rejects(fetch(previousEndpoint))
  assert.equal((await page.evaluate(() => window.taskflow.mcp.listen(undefined, 65536))).ok, false)
  assert.equal((await status()).port, port)
  const issueKeyButton = section.getByRole('button', { name: /^(生成|重置)个人密钥$/ })
  await issueKeyButton.hover()
  await captureElectronWindow(app, join(directory, 'mcp-settings.png'))
  await issueKeyButton.click()
  const input = page.getByLabel('新生成的 MCP 密钥')
  await input.waitFor()
  const token = await input.inputValue()
  await page.getByRole('button', { name: '复制 Codex 配置' }).click()
  await page.getByText('Codex TOML 配置已复制', { exact: true }).waitFor()
  assert.ok(await app.evaluate((_, { token, endpoint }) => globalThis.copiedMcpConfig ===
    '[mcp_servers.gitea-task-flow]\nurl = "' + endpoint + '"\nhttp_headers = { Authorization = "Bearer ' + token + '" }\n', { token, endpoint }))
  await page.getByRole('button', { name: '复制通用 JSON' }).click()
  await page.getByText('通用 JSON 配置已复制', { exact: true }).waitFor()
  assert.ok(await app.evaluate((_, token) => JSON.parse(globalThis.copiedMcpConfig).mcpServers['gitea-task-flow'].headers.Authorization === 'Bearer ' + token, token))
  await page.getByRole('button', { name: '完成', exact: true }).click()
  await page.getByRole('button', { name: '连接设置' }).click()
  await section.locator('summary').click()
  await section.getByRole('button', { name: '重置个人密钥' }).waitFor()
  for (const theme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: theme })
    await page.waitForFunction(value => document.documentElement.dataset.theme === value, theme)
    await section.scrollIntoViewIfNeeded()
    await section.evaluate(async el => {
      await Promise.allSettled(el.getAnimations({ subtree: true }).filter(animation =>
        animation.effect?.getComputedTiming().endTime !== Infinity).map(animation => animation.finished))
    })
    const network = await section.locator('.el-select__wrapper').boundingBox()
    const port = await section.locator('.el-input-number').boundingBox()
    assert.ok(Math.abs(network.y - port.y) < 1 && Math.abs(network.height - port.height) < 1)
    assert.ok(await section.evaluate(el => el.scrollWidth <= el.clientWidth))
    const bounds = await section.boundingBox()
    const png = await app.evaluate(async ({ BrowserWindow }, bounds) => {
      const rect = { x: Math.floor(bounds.x), y: Math.floor(bounds.y), width: Math.ceil(bounds.width), height: Math.ceil(bounds.height) }
      return (await BrowserWindow.getAllWindows()[0].capturePage(rect, { stayHidden: true })).toPNG()
    }, bounds)
    await writeFile(join(directory, 'mcp-panel-' + theme + '.png'), Buffer.from(png))
  }
  await page.emulateMedia({ colorScheme: null })
  await page.getByRole('button', { name: '完成', exact: true }).click()
  return token
}
async function connect(mode = 'legacy') {
  if (client) await client.close()
  client = new Client({ name: 'taskflow-smoke', version: '1.0' }, { versionNegotiation: { mode } })
  await client.connect(new StreamableHTTPClientTransport(new URL(endpoint), { requestInit: { headers: { Authorization: 'Bearer ' + key } } }))
}
const seen = new Set()
async function invoke(name, args = {}, error) {
  seen.add(name)
  const result = await client.callTool({ name, arguments: args })
  const data = result.structuredContent ?? JSON.parse(result.content[0].text)
  if (error) assert.equal(data.code, error, name + ': ' + JSON.stringify(data))
  else assert.ok(!result.isError, name + ': ' + JSON.stringify(data))
  return data
}
async function probe(token = '', headers = {}) {
  return (await fetch(endpoint, { method: 'POST', headers: { Authorization: 'Bearer ' + token, ...headers }, body: '{}' })).status
}
try {
  await launch()
  let initial = await status()
  assert.equal(initial.address, '127.0.0.1')
  if (!initial.endpoint && initial.error?.includes('占用')) {
    for (const { address } of initial.interfaces.filter(item => item.address !== initial.address)) {
      initial = (await page.evaluate(address => window.taskflow.mcp.listen(address), address)).data
      if (initial.endpoint) break
    }
  }
  assert.ok(initial.endpoint, initial.error)
  endpoint = initial.endpoint
  assert.equal(new URL(endpoint).port, '61133')
  assert.equal(await probe(), 401)
  assert.equal((await page.evaluate(() => window.taskflow.mcp.issueKey())).ok, false)
  await login()
  key = await mint()
  assert.equal(key.length, 43)
  assert.ok(!(await readFile(join(directory, 'mcp.json'), 'utf8')).includes(key))
  assert.equal(await probe('invalid'), 401)
  assert.equal(await probe(key, { Origin: 'http://unexpected.example' }), 403)
  await connect()
  const listed = await client.listTools()
  assert.equal(new Set(listed.tools.map(t => t.name)).size, listed.tools.length)
  assert.ok(listed.tools.every(t => t.inputSchema && t.outputSchema && t.annotations))
  assert.deepEqual((await invoke('workspace_get')).repos, [repo, second])
  assert.equal((await invoke('repository_list')).total, 2)
  await invoke('workspace_refresh', { repos: [repo] })
  await invoke('issue_list', { repos: ['team/hidden'] }, 'FORBIDDEN')
  assert.equal((await invoke('issue_get', { repo, number: 1 })).record.title, 'one 初始事项')
  assert.equal((await invoke('issue_get', { repo: second, number: 1 })).record.title, 'two 初始事项')
  for (const [kind, repository, path] of [
    ['project', second, '项目: 协作项目'],
    ['milestone', second, '项目: 协作项目 -> 里程碑: 第一周'],
    ['issue', second, '项目: 协作项目 -> 里程碑: 第一周 -> 工单: #1 two 初始事项'],
    ['project', repo, '项目: 未分配项目'],
    ['milestone', repo, '项目: 未分配项目 -> 里程碑: 未分配里程碑']
  ]) {
    const row = page.locator(`.tree-node.${kind}[data-repo="${repository}"]`).first()
    await row.click({ button: 'right' })
    await page.getByRole('menuitem', { name: '复制MCP信息', exact: true }).click()
    assert.equal(await app.evaluate(() => globalThis.copiedMcpConfig), 'mcp: gitea-task-flow -> ' + path)
  }
  const first = await invoke('issue_list', { limit: 1 })
  assert.equal((await invoke('issue_list', { limit: 1, cursor: first.nextCursor })).items[0].repo, second)
  const url = mock.baseUrl + '/' + second + '/issues/1'
  assert.equal((await invoke('issue_preview', { url })).html_url, url)
  await page.locator('.tree-node.issue').first().click()
  const draft = page.locator('.comment-editor .ProseMirror[contenteditable="true"]')
  await draft.fill('尚未发表的桌面草稿')
  let project = await invoke('project_create', { repo, title: 'MCP 项目' })
  let milestone = await invoke('milestone_create', { repo, friday: '2026-11-20' })
  assert.ok(milestone.record.due_on.startsWith('2026-11-22'))
  await invoke('milestone_create', { repo, friday: '2026-11-19' }, 'VALIDATION')
  let label = await invoke('label_create', { repo, name: '验收', color: '409eff' })
  assert.equal((await invoke('assignee_list', { repo, search: 'csyh' })).total, 1)
  for (const [kind, entity] of [['project', project], ['milestone', milestone], ['label', label]]) {
    const id = entity.record.id
    assert.equal((await invoke(kind + '_list', { repo })).total, 1)
    assert.equal((await invoke(kind + '_get', { repo, id })).revision, entity.revision)
    const updated = await invoke(kind + '_update', { repo, id, revision: entity.revision, description: '修改说明' })
    const tool = kind === 'label' ? 'label_set_archived' : kind + '_set_state'
    const closed = await invoke(tool, { repo, id, revision: updated.revision, ...(kind === 'label' ? { archived: true } : { state: 'closed' }) })
    await invoke(tool, { repo, id, revision: closed.revision, ...(kind === 'label' ? { archived: false } : { state: 'open' }) })
  }
  const file = { name: 'progress.txt', mimeType: 'text/plain', size: 6, repo }
  const part = await invoke('file_put_chunk', { ...file, offset: 0, base64: 'YWJj' })
  await invoke('file_put_chunk', { ...file, repo: second, offset: 3, fileId: part.fileId, base64: 'ZGVm' }, 'FILE_HANDLE')
  await invoke('file_put_chunk', { ...file, offset: 3, fileId: part.fileId, base64: 'ZGVm' })
  let issue = await invoke('issue_create', { repo, title: '端到端验收', project: project.record.id, milestone: milestone.record.id,
    labels: [label.record.id], files: [{ fileId: part.fileId }] })
  assert.ok(issue.record.body.includes('progress.txt'))
  const target = { repo, number: issue.record.number }
  await page.locator('.tree-node.issue[data-repo="team/one"][data-issue-number="' + target.number + '"]').waitFor()
  const asset = issue.attachments[0]
  const attachment = await invoke('attachment_get', { ...target, uuid: asset.uuid })
  assert.equal((await invoke('file_read_chunk', { repo, fileId: attachment.fileId, offset: 0 })).base64, 'YWJjZGVm')
  await invoke('attachment_get', { repo: second, number: 1, uuid: asset.uuid }, 'FORBIDDEN')
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jFa0AAAAASUVORK5CYII='
  const picture = await invoke('attachment_upload', { ...target, file: { name: '图.png', mimeType: 'image/png', base64: png } })
  assert.equal((await invoke('attachment_get', { ...target, uuid: picture.uuid })).preview, png)
  assert.equal((await invoke('attachment_list', target)).total, 2)
  const old = issue.revision
  issue = await invoke('issue_update', { ...target, revision: old, dueDate: '2026-11-22', assignees: ['tester'] })
  await invoke('issue_update', { ...target, revision: old, title: '陈旧修改' }, 'CONFLICT')
  const comment = await invoke('comment_create', { ...target, body: '网关连接异常' })
  mock.flags.noTimeline = true
  assert.ok((await invoke('timeline_list', target)).warning)
  mock.flags.noTimeline = false
  const search = await invoke('issue_search', { search: '网连', onlyMine: true })
  assert.equal(search.total, 1)
  const updated = await invoke('comment_update', { ...target, id: comment.record.id, revision: comment.revision, body: '已解决' })
  await invoke('comment_delete', { ...target, id: comment.record.id, revision: updated.revision })
  mock.flags.loseCommentResponse = true
  const lost = await invoke('comment_create', { ...target, body: '已提交但连接中断' }, 'NETWORK')
  assert.equal(lost.outcome, 'unknown')
  const committed = (await invoke('timeline_list', target)).items.filter(e => e.record.body === '已提交但连接中断')
  assert.equal(committed.length, 1)
  for (const state of ['closed', 'open']) issue = await invoke('issue_set_state', { ...target, revision: issue.revision, state })
  const tree = await invoke('tree_get', { repos: [repo], onlyMine: true })
  assert.equal(tree.tree[0].children[0].children[0].issueNumber, target.number)
  assert.equal((await invoke('dashboard_get', { repos: [repo], onlyMine: true })).open, 1)
  const jpeg = await invoke('dashboard_export_jpeg', { repos: [repo], onlyMine: true })
  const bytes = []
  let offset = 0
  do {
    const chunk = await invoke('file_read_chunk', { fileId: jpeg.fileId, repo, offset })
    bytes.push(Buffer.from(chunk.base64, 'base64')); offset = chunk.nextOffset
  } while (offset < jpeg.size)
  assert.equal(Buffer.concat(bytes).readUInt16BE(), 0xffd8)
  assert.equal(Buffer.concat(bytes).readUInt16BE(jpeg.size - 2), 0xffd9)
  assert.equal(await draft.innerText(), '尚未发表的桌面草稿')
  await draft.fill('')
  const remote = mock.stores.get(repo).issues.find(i => i.number === 1)
  remote.body = '外部更新'; remote.content_version++; remote.updated_at = new Date().toISOString()
  await invoke('workspace_refresh', { repos: [repo] })
  const desktopMark = page.locator('.tree-node.issue[data-repo="team/one"][data-issue-number="1"] .issue-change-badge')
  await desktopMark.waitFor()
  const read = await invoke('issue_get', { repo, number: 1 })
  await invoke('timeline_list', { repo, number: 1 })
  assert.ok((await invoke('changes_list', { repo })).items[remote.id])
  await invoke('changes_ack', { repo, number: 1, changeToken: read.changeToken })
  await desktopMark.waitFor({ state: 'hidden' })
  assert.equal((await invoke('changes_list', { repo })).items[remote.id], undefined)
  await invoke('changes_reset')
  mock.flags.failLabels = true
  const partial = await invoke('issue_update', { ...target, revision: issue.revision, title: '已保存标题', labels: [] }, 'PARTIAL_SAVE')
  assert.deepEqual(partial.recovery.completed, ['fields'])
  mock.flags.failLabels = false
  mock.flags.failUpload = true
  const recovery = await invoke('issue_create', { repo, title: '恢复测试', files: [{ name: 'retry.txt', base64: 'YQ==' }] }, 'PARTIAL_SAVE')
  assert.ok(recovery.recovery.number)
  mock.flags.failList = true
  await invoke('workspace_refresh', {}, 'HTTP')
  mock.flags.failList = false
  mock.repos[0].archived = true
  await invoke('issue_create', { repo, title: '只读' }, 'ARCHIVED')
  mock.repos[0].archived = false
  assert.deepEqual([...seen].sort(), listed.tools.map(t => t.name).sort())
  await connect({ pin: '2026-07-28' })
  assert.deepEqual((await client.listTools()).tools.map(t => t.name).sort(), [...seen].sort())
  assert.equal((await invoke('issue_get', target)).record.number, target.number)
  const previous = key
  key = (await page.evaluate(() => window.taskflow.mcp.issueKey())).data
  assert.equal(await probe(previous), 401)
  await client.close(); client = undefined
  await app.close(); app = undefined
  await assert.rejects(fetch(endpoint, { method: 'POST' }))
  blocker = createServer()
  const savedPort = Number(new URL(endpoint).port)
  await new Promise((resolve, reject) => blocker.once('error', reject).listen(savedPort, new URL(endpoint).hostname, resolve))
  await launch()
  assert.equal((await status()).error, `端口 ${savedPort} 已被占用。`)
  await new Promise(resolve => blocker.close(resolve)); blocker = undefined
  assert.ok((await page.evaluate(() => window.taskflow.mcp.listen())).data.endpoint)
  assert.equal(await probe(key), 401)
  await login()
  await connect()
  assert.equal((await invoke('workspace_get')).user.login, 'tester')
  const local = await page.evaluate(async () => {
    const api = window.taskflow.mcp
    const result = await api.listen('127.0.0.1')
    if (!result.ok) throw new Error(result.error.message)
    return result.data
  })
  if (local.endpoint) {
    assert.equal(local.endpoint, `http://127.0.0.1:${savedPort}/mcp`)
    endpoint = local.endpoint
  } else {
    assert.equal(local.error, `端口 ${savedPort} 已被占用。`)
    assert.equal((await page.evaluate(address => window.taskflow.mcp.listen(address), new URL(endpoint).hostname)).data.endpoint, endpoint)
  }
  await connect()
  assert.equal((await invoke('workspace_get')).user.login, 'tester')
  if (await app.evaluate(({ safeStorage }) => safeStorage.isAsyncEncryptionAvailable())) {
    for (const format of ['json', 'codex']) {
      assert.ok((await page.evaluate(format => window.taskflow.mcp.copyConfig(format), format)).ok)
      assert.ok(await app.evaluate((_, { key, endpoint }) => globalThis.copiedMcpConfig.includes('Bearer ' + key) && globalThis.copiedMcpConfig.includes(endpoint), { key, endpoint }))
    }
  }
  await page.evaluate(() => window.taskflow.logout())
  assert.equal(await probe(key), 401)
  await login('other')
  assert.equal(await probe(key), 401)
  key = (await page.evaluate(() => window.taskflow.mcp.issueKey())).data
  await connect()
  assert.equal((await invoke('workspace_get')).user.login, 'other')
  mock.repos[0].permissions.admin = false
  await invoke('comment_delete', { ...target, id: committed[0].record.id, revision: committed[0].revision }, 'FORBIDDEN')
  await page.evaluate(() => window.taskflow.mcp.revoke())
  assert.equal(await probe(key), 401)
  console.log('MCP smoke passed: ' + listed.tools.length + ' tools, Electron, LAN transport, key lifecycle, conflict recovery and JPEG export.')
} finally {
  if (client) await client.close().catch(() => {})
  if (app) await app.close().catch(() => {})
  if (blocker) await new Promise(resolve => blocker.close(resolve))
  await mock.close()
}
