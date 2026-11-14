import { _electron as electron } from 'playwright'
import electronPath from 'electron'
import { createServer } from 'node:http'
import { mkdir, readFile, mkdtemp } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'
import { checkRefreshShortcut } from './refresh-shortcut-check.mjs'
import { captureElectronWindow } from './electron-screenshot.mjs'

// All writes in this script target only this in-process mock server.
// Live mode explicitly blocks non-GET requests in the Electron main process.
const live = process.argv.includes('--live')
let snapshotRequests = 0
const output = resolve('test-results')
await mkdir(output, { recursive: true })
const userData = await mkdtemp(join(output, live ? 'live-session-' : 'mock-session-'))
const user = { id: 1, login: 'tester', full_name: '示例用户' }
const projects = [{ id: 1, title: '云平台建设', description: '平台迭代与基础能力建设', is_closed: false }, { id: 2, title: '数据与分析', description: '数据治理与可视化', is_closed: false }, { id: 3, title: '运维保障', description: '', is_closed: false }]
const milestones = [{ id: 10, title: '2026-11-13 · 第一阶段', description: '', due_on: '2026-11-13T00:00:00Z', state: 'open' }, { id: 11, title: '2026-11-20 · 第二阶段', description: '', due_on: '2026-11-20T00:00:00Z', state: 'open' }]
const titles = ['完成设备接入与告警规则配置', '梳理用户权限与角色模型', '实现能源数据趋势分析', '搭建服务监控与日志看板', '完善 API 文档与集成说明', '设备历史数据查询优化', '编写版本验收清单', '联调工作与问题跟踪']
const issues = titles.map((title, index) => ({ id: 100 + index, number: 100 + index, title, body: '### 工作目标\n完成本阶段的功能交付，确保运行稳定、信息可追踪。\n\n### 实施内容\n- 梳理当前需求及业务边界\n- 完成实现与联调验证\n- 补充验收说明与使用文档\n\n> 验收标准：核心流程通过验证，异常情况可清晰定位。', state: 'open', project_id: index === 7 ? 0 : index % 3 + 1, milestone: index === 7 ? null : milestones[index % 2], assignees: [user], labels: [{ id: 1, name: '功能迭代', color: '4285F4' }], user, created_at: '2026-11-01T01:00:00Z', updated_at: `2026-11-${String(10 - index).padStart(2, '0')}T02:00:00Z`, due_date: '2026-11-13T00:00:00Z', content_version: 1, comments: 1, html_url: 'http://example.test/team/demo/issues/' + (100 + index) }))
const comments = new Map(issues.map(i => [i.number, [{ id: 1, user, body: '需求已确认，按计划推进。相关问题请在这里同步。', created_at: '2026-11-10T03:00:00Z', updated_at: '2026-11-10T03:00:00Z' }]]))
let writes = 0
let server
let baseUrl = process.env.GITEA_BASE_URL || 'http://10.52.41.10:3000'
const username = live ? process.env.GITEA_USERNAME : 'tester'
const password = live ? process.env.GITEA_PASSWORD : 'smoke-secret'
if (!username || !password) throw new Error('Live mode requires GITEA_USERNAME and GITEA_PASSWORD environment variables.')
if (!live) {
  server = createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json')
    const send = (data, status = 200) => { res.statusCode = status; res.end(JSON.stringify(data)) }
    const url = new URL(req.url, 'http://localhost'), path = url.pathname
    if (req.headers.authorization !== 'Basic ' + Buffer.from('tester:smoke-secret').toString('base64')) return send({}, 401)
    let body = ''; for await (const chunk of req) body += chunk
    const data = body ? JSON.parse(body) : {}, method = req.method
    if (method !== 'GET') writes++
    const repo = { id: 1, full_name: 'team/demo', name: 'demo', owner: user, has_issues: true, archived: false, permissions: { push: true, pull: true, admin: false } }
    function list(items) { res.setHeader('X-Total-Count', String(items.length)); const page = Number(url.searchParams.get('page') || 1); const limit = Number(url.searchParams.get('limit') || 50); send(items.slice((page - 1) * limit, page * limit)) }
    if (path === '/api/v1/user') return send(user)
    if (path === '/api/v1/user/repos') return list([repo])
    if (path === '/api/v1/repos/team/demo') return send(repo)
    if (path.endsWith('/assignees')) return send([user])
    if (path.endsWith('/labels')) {
      const labels = [{ id: 1, name: '功能迭代', color: '4285F4' }]
      if (method === 'PUT') { const item = issues.find(i => path.endsWith(`/issues/${i.number}/labels`)); if (!item) return send({}, 404); item.labels = labels.filter(label => data.labels.includes(label.id)); return send(item.labels) }
      return list(labels)
    }
    const groupMatch = path.match(/\/(projects|milestones)(?:\/(\d+))?(?:\/(open|close))?$/)
    if (groupMatch) {
      const [, kind, id, action] = groupMatch, items = kind === 'projects' ? projects : milestones
      if (!id && method === 'GET') return list(items)
      if (!id && method === 'POST') { const item = { ...data, id: 50 + items.length, ...(kind === 'projects' ? { is_closed: false } : { state: 'open' }) }; items.push(item); return send(item, 201) }
      const item = items.find(i => i.id === Number(id)); if (!item) return send({}, 404)
      if (action) item.is_closed = action === 'close'
      else if (method === 'PATCH') Object.assign(item, data)
      return send(item)
    }
    if (path.endsWith('/timeline')) return list([])
    const issueMatch = path.match(/\/issues(?:\/(\d+))?(\/comments)?$/)
    if (issueMatch) {
      const [, number, commentPath] = issueMatch
      if (!number && method === 'GET') { snapshotRequests++; return list(issues) }
      if (!number && method === 'POST') { const item = { ...issues[0], ...data, id: 1000 + issues.length, number: 1000 + issues.length, project_id: data.project, milestone: milestones.find(m => m.id === data.milestone) || null, assignees: data.assignees.map(login => ({ ...user, login })), due_date: data.due_date || null, comments: 0 }; issues.push(item); comments.set(item.number, []); return send(item, 201) }
      const item = issues.find(i => i.number === Number(number)); if (!item) return send({}, 404)
      if (commentPath) {
        const entries = comments.get(item.number)
        if (method === 'POST') { const comment = { id: entries.length + 1, user, body: data.body, created_at: new Date().toISOString(), updated_at: new Date().toISOString() }; entries.push(comment); item.comments++; return send(comment, 201) }
        return list(entries)
      }
      if (method === 'PATCH') {
        if (data.content_version !== undefined && data.content_version !== item.content_version) return send({}, 409)
        if (data.body !== undefined) item.content_version++
        if (data.project !== undefined) item.project_id = data.project
        if (data.milestone !== undefined) { item.milestone = milestones.find(m => m.id === data.milestone) || null; delete data.milestone }
        if (data.assignees) { item.assignees = data.assignees.map(login => ({ ...user, login })); delete data.assignees }
        if (data.unset_due_date) item.due_date = null
        else if (data.due_date) item.due_date = data.due_date
        delete data.content_version; Object.assign(item, data)
      }
      return send(item)
    }
    send({}, 404)
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  baseUrl = `http://127.0.0.1:${server.address().port}`
}
let application
const errors = []
try {
  const launchEnv = { ...process.env, TASKFLOW_USER_DATA: userData, TASKFLOW_TEST_HIDE: '1' }
  delete launchEnv.ELECTRON_RUN_AS_NODE
  const launch = () => electron.launch({ executablePath: process.env.TASKFLOW_EXECUTABLE || electronPath, args: process.env.TASKFLOW_EXECUTABLE ? [] : ['.'], env: launchEnv, timeout: 30000 })
  application = await launch()
  if (live) await application.evaluate(() => { const original = globalThis.fetch; globalThis.fetch = (url, options) => { if (options?.method && options.method !== 'GET') throw new Error('Live write blocked by smoke test'); return original(url, options) } })
  let page = await application.firstWindow()
  page.setDefaultTimeout(15000)
  page.on('pageerror', error => errors.push(error.stack || error.message))
  await page.getByRole('button', { name: '连接 Gitea 仓库' }).waitFor()
  const security = await application.evaluate(({ BrowserWindow }) => { const p = BrowserWindow.getAllWindows()[0].webContents.getLastWebPreferences(); return { sandbox: p.sandbox, contextIsolation: p.contextIsolation, nodeIntegration: p.nodeIntegration } })
  assert.deepEqual(security, { sandbox: true, contextIsolation: true, nodeIntegration: false })
  await captureElectronWindow(application, join(output, 'welcome.png'))
  await page.getByRole('button', { name: '连接 Gitea 仓库' }).click()
  const dialog = page.getByRole('dialog', { name: '连接 Gitea' })
  await dialog.locator('input').nth(0).fill(baseUrl)
  await dialog.locator('input').nth(1).fill(username)
  await dialog.locator('input[type=password]').fill(password)
  if (!live) await dialog.locator('.el-checkbox').click()
  await dialog.getByRole('button', { name: '测试连接' }).click()
  await dialog.getByText(/连接成功/).waitFor({ timeout: 30000 })
  await dialog.getByRole('button', { name: '保存并连接' }).click()
  await page.locator('.tree-node.issue').first().waitFor({ timeout: 60000 })
  await page.locator('.tree-node.issue').first().click()
  await page.locator('.detail-scroll h2').waitFor()
  console.log('Connected and loaded work tree')
  await captureElectronWindow(application, join(output, live ? 'live-workspace.png' : 'workspace.png'))
  const summary = { visibleIssues: await page.locator('.tree-node.issue').count(), visibleProjects: await page.locator('.tree-node.project').count() }
  assert.equal(await page.locator('body').evaluate(el => el.scrollWidth <= innerWidth), true)
  assert.equal(await page.evaluate(() => typeof window.require), 'undefined')
  const external = await page.evaluate(() => window.taskflow.openExternal('file:///C:/Windows'))
  assert.equal(external.ok, false)
  if (!live) {
    assert.equal(summary.visibleIssues, 8)
    // Keep the native dialog unattended while exercising the real JPEG renderer, IPC and file write.
    const jpegPath = join(userData, 'dashboard.jpg')
    await application.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath })
    }, jpegPath)
    await page.getByRole('button', { name: '数据看板', exact: true }).click()
    assert.equal(await page.locator('.dashboard-issue').count(), issues.length)
    await page.getByRole('button', { name: '导出 JPEG', exact: true }).click()
    await page.getByText('看板图片已保存', { exact: true }).waitFor()
    const jpeg = await readFile(jpegPath)
    assert.equal(jpeg.readUInt16BE(0), 0xffd8)
    assert.equal(jpeg.readUInt16BE(jpeg.length - 2), 0xffd9)
    await page.getByRole('button', { name: '返回工作目录', exact: true }).click()
    const target = page.locator('.tree-node.issue').nth(1)
    const number = Number(await target.getAttribute('data-issue-number'))
    const targetTitle = issues.find(issue => issue.number === number).title
    await page.locator('.comment-editor .ProseMirror').fill('主窗口草稿')
    await target.click({ button: 'right' })
    const opening = application.waitForEvent('window')
    await page.getByRole('menuitem', { name: '独立窗口打开', exact: true }).click()
    const child = await opening
    child.on('pageerror', error => errors.push(error.stack || error.message))
    await child.getByRole('heading', { name: targetTitle, exact: true }).waitFor()
    assert.equal(await child.locator('.tree-panel').count(), 0)
    assert.equal((await child.evaluate(() => window.taskflow.logout())).ok, false)
    await child.getByRole('button', { name: '编辑', exact: true }).click()
    const childEditor = child.getByRole('dialog', { name: /编辑工作内容/ })
    await childEditor.getByRole('textbox', { name: '工作说明', exact: true }).fill('独立窗口保存的工作说明')
    await childEditor.getByRole('button', { name: '保存', exact: true }).click()
    await child.locator('.detail-scroll .markdown').getByText('独立窗口保存的工作说明', { exact: true }).waitFor()
    await child.locator('.comment-editor .ProseMirror').fill('来自独立窗口的评论')
    await child.getByRole('button', { name: '评论', exact: true }).click()
    await child.locator('.comment').getByText('来自独立窗口的评论').waitFor()
    const deniedDelete = await child.evaluate(async () => {
      const params = new URLSearchParams(location.hash.slice(1))
      const context = { generation: Number(params.get('generation')), repo: params.get('repo') }
      return window.taskflow.deleteComment(context, Number(params.get('issue')) + 1, 1, '')
    })
    assert.equal(deniedDelete.error.code, 'FORBIDDEN')
    await child.getByRole('button', { name: '刷新', exact: true }).click()
    await child.getByRole('heading', { name: targetTitle, exact: true }).waitFor()
    await child.close()
    assert.equal(await page.locator('.comment-editor .ProseMirror').textContent(), '主窗口草稿')
    await page.locator('.comment-editor .ProseMirror').press('ControlOrMeta+a')
    await page.keyboard.press('Backspace')
    await checkRefreshShortcut(page, () => snapshotRequests)
    await page.getByRole('button', { name: '编辑', exact: true }).click()
    const editDialog = page.getByRole('dialog', { name: /编辑工作内容/ })
    await editDialog.locator('input').first().fill('更新后的示例工作')
    await editDialog.getByRole('textbox', { name: '工作说明', exact: true }).fill('应用内更新的正文不应触发变更标记')
    await editDialog.getByRole('button', { name: '保存' }).click()
    await page.getByRole('heading', { name: '更新后的示例工作', exact: true }).waitFor()
    console.log('Issue editing verified')
    assert(issues.some(i => i.title === '更新后的示例工作'))
    await page.locator('.comment-editor .ProseMirror').fill('记录自动化验证进展')
    await page.getByRole('button', { name: '评论', exact: true }).click()
    await page.locator('.comment').getByText('记录自动化验证进展').waitFor()
    await page.getByRole('button', { name: '刷新', exact: true }).click()
    await page.waitForFunction(() => !document.querySelector('.tree-panel .el-loading-mask') && !document.querySelector('.detail-panel > .el-loading-mask'))
    const editedNumber = issues.find(item => item.title === '更新后的示例工作').number
    assert.equal(await page.locator(`.tree-node.issue[data-issue-number="${editedNumber}"] .issue-change-badge`).count(), 0, 'Own edit and comment must not be marked')
    const commentEditor = page.locator('.comment-editor .ProseMirror')
    const initialHeight = await commentEditor.evaluate(element => element.clientHeight)
    await commentEditor.fill(Array.from({ length: 8 }, (_, index) => `应当被保护的草稿 ${index + 1}`).join('\n'))
    await page.waitForFunction(height => document.querySelector('.comment-editor .ProseMirror')?.clientHeight > height, initialHeight)
    const nextNumber = await page.locator('.tree-node.issue').nth(1).getAttribute('data-issue-number')
    await page.locator('.tree-node.issue').nth(1).click()
    await page.getByRole('button', { name: '放弃评论', exact: true }).click()
    await page.locator('.detail-panel .issue-id').filter({ hasText: `#${nextNumber}` }).waitFor()
    assert.equal(await page.locator('.comment-editor .ProseMirror').textContent(), '')
    assert.deepEqual(errors, [], 'Clearing a draft and switching work items must release the editor safely')
    await page.locator('.comment-editor .ProseMirror').fill('放弃评论并切换到分组')
    await page.locator('.tree-node.project').first().click()
    await page.getByRole('button', { name: '放弃评论', exact: true }).click()
    await page.locator('.detail-placeholder').waitFor()
    assert.deepEqual(errors, [], 'Switching to a group must safely unmount the editor')
    await page.locator('.tree-node.issue').nth(1).click()
    await page.locator('.comment-editor .ProseMirror').waitFor()
    await page.getByRole('button', { name: '编辑', exact: true }).click()
    await editDialog.locator('input').first().fill('冲突中的草稿')
    const issueId = Number((await editDialog.locator('.el-dialog__title').innerText()).match(/#(\d+)/)[1])
    issues.find(i => i.number === issueId).body = '其他人更新的内容'
    await editDialog.getByRole('button', { name: '保存' }).click()
    await editDialog.getByText('服务端内容发生变化，当前草稿已保留。').waitFor()
    assert.equal(await editDialog.locator('input').first().inputValue(), '冲突中的草稿')
    await editDialog.getByRole('button', { name: '加载最新版本，保留旧草稿供合并' }).click()
    await editDialog.getByText('冲突前的草稿（供复制和合并）').waitFor()
    await editDialog.getByRole('button', { name: '取消', exact: true }).click()
    console.log('Comment draft and edit conflict verified')
    await page.getByRole('button', { name: '项目配置', exact: true }).click()
    const manager = page.getByRole('dialog', { name: '项目配置' })
    await manager.getByRole('button', { name: '新建项目', exact: true }).click()
    await manager.locator('input').last().fill('自动化验证项目')
    await manager.getByRole('button', { name: '保存', exact: true }).click()
    await manager.getByText('自动化验证项目', { exact: true }).waitFor()
    const groupIssues = issues.map(issue => issue.state)
    async function editAndReopen(group) {
      const row = manager.getByRole('row').filter({ has: page.getByRole('cell', { name: group.title, exact: true }) })
      await row.getByRole('button', { name: '编辑', exact: true }).click()
      const description = '已通过配置窗口更新描述'
      await manager.getByRole('textbox', { name: '配置描述' }).fill(description)
      await manager.getByRole('button', { name: '保存', exact: true }).click()
      await row.getByRole('button', { name: '关闭', exact: true }).click()
      await row.getByRole('button', { name: '重新打开', exact: true }).waitFor()
      assert.equal(group.description, description)
      const closed = () => 'is_closed' in group ? group.is_closed : group.state === 'closed'
      assert.equal(closed(), true)
      assert.deepEqual(issues.map(issue => issue.state), groupIssues)
      await row.getByRole('button', { name: '重新打开', exact: true }).click()
      await row.getByRole('button', { name: '关闭', exact: true }).waitFor()
      assert.equal(closed(), false)
    }
    await editAndReopen(projects.at(-1))
    await manager.getByText('里程碑', { exact: true }).first().click()
    await editAndReopen(milestones[0])
    await manager.locator('.el-dialog__headerbtn').click()
    console.log('Project creation verified')
    await page.getByRole('button', { name: '新建工作内容', exact: true }).click()
    const create = page.getByRole('dialog', { name: '新建工作内容' })
    await create.locator('input').first().fill('自动化创建工作')
    await create.getByRole('button', { name: '保存', exact: true }).click()
    await page.getByRole('heading', { name: '自动化创建工作', exact: true }).waitFor()
    await page.waitForFunction(() => !document.querySelector('.tree-panel .el-loading-mask'))
    const createdNumber = issues.find(item => item.title === '自动化创建工作').number
    assert.equal(await page.locator(`.tree-node.issue[data-issue-number="${createdNumber}"] .issue-change-badge`).count(), 0, 'Own creation must not be marked')
    await page.getByRole('button', { name: '关闭', exact: true }).click()
    await page.getByRole('button', { name: '重新打开', exact: true }).waitFor()
    await page.getByRole('button', { name: '重新打开', exact: true }).click()
    await page.getByRole('button', { name: '关闭', exact: true }).waitFor()
    console.log('Issue creation and state changes verified')
    await page.getByRole('button', { name: '连接设置', exact: true }).click()
    const settings = page.getByRole('dialog', { name: '连接 Gitea', exact: true })
    await settings.getByRole('button', { name: '一键清理变更标识', exact: true }).click()
    await page.getByText('已同步最新未关闭清单，并清理全部变更标识。', { exact: true }).waitFor()
    assert.equal(await page.locator('.issue-change-badge').count(), 0)
    await settings.getByRole('button', { name: '完成', exact: true }).click()
    await settings.waitFor({ state: 'hidden' })
    console.log('Bulk change reset verified')
    const stored = await readFile(join(userData, 'connection.json'), 'utf8')
    assert(!stored.includes('smoke-secret')); assert(JSON.parse(stored).secret)
    await application.close()
    application = await launch(); page = await application.firstWindow()
    page.setDefaultTimeout(15000)
    page.on('pageerror', error => errors.push(error.stack || error.message))
    await page.locator('.tree-node.issue').first().waitFor({ timeout: 60000 })
    assert.equal(await page.locator('.user-chip').innerText(), user.full_name || user.login)
    await page.getByRole('button', { name: '退出登录', exact: true }).click()
    await page.getByRole('button', { name: '连接 Gitea 仓库' }).waitFor()
    assert.equal(JSON.parse(await readFile(join(userData, 'connection.json'), 'utf8')).secret, undefined)
  }
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({ mode: live ? 'live-read-only' : 'mock', summary, mockWrites: writes, security, rendererErrors: errors, restartVerified: !live, screenshots: output }, null, 2))
} catch (error) {
  if (application) {
    await captureElectronWindow(application, join(output, 'failure.png')).catch(() => {})
  }
  console.error('Renderer errors:', errors)
  throw error
} finally {
  if (application) { await application.evaluate(({ BrowserWindow }) => { for (const w of BrowserWindow.getAllWindows()) w.destroy() }).catch(() => {}); await application.close().catch(() => {}) }
  if (server) await new Promise(resolve => server.close(resolve))
}
