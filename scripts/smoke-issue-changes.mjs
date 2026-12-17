import { createServer as createHttpServer } from 'node:http'
import { createServer as createViteServer } from 'vite'
import { chromium } from 'playwright'
import { resolve } from 'node:path'
import { mkdir } from 'node:fs/promises'
import assert from 'node:assert/strict'

// All traffic goes to this mock server; snapshots use a fresh, isolated directory.
const user = { id: 1, login: 'changes-tester', full_name: '测试用户' }
const repo = { id: 1, full_name: 'test/changes', name: 'changes', owner: user, has_issues: true, archived: false }
const project = { id: 1, title: '本地变更跟踪', description: '', is_closed: false }
const milestone = { id: 1, title: '本周工作', description: '', due_on: null, state: 'open' }
const makeIssue = number => ({ id: number, number, title: `变更跟踪测试 ${number}`, body: '初始正文', state: 'open', project_id: 1, milestone, assignees: [user], labels: [], user,
  created_at: '2026-11-12T00:00:00Z', updated_at: '2026-11-12T00:00:00Z', due_date: null, comments: 0, html_url: `https://example.test/test/changes/issues/${number}` })
let issues = [makeIssue(1), makeIssue(2), makeIssue(3)]
let commentRequests = 0, issueRequests = 0, failDetail = false, failList = false
const mock = createHttpServer(async (request, response) => {
  response.setHeader('Content-Type', 'application/json')
  const url = new URL(request.url, 'http://localhost'), path = url.pathname
  const send = (data, status = 200) => { response.statusCode = status; response.end(JSON.stringify(data)) }
  const list = items => {
    response.setHeader('X-Total-Count', String(items.length))
    const page = Number(url.searchParams.get('page') || 1), limit = Number(url.searchParams.get('limit') || 100)
    send(items.slice((page - 1) * limit, page * limit))
  }
  if (request.method !== 'GET') {
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const data = JSON.parse(Buffer.concat(chunks).toString() || '{}')
    const number = Number(path.match(/\/issues\/(\d+)/)?.[1]), item = issues.find(item => item.number === number)
    if (request.method === 'POST' && path.endsWith('/comments') && item) {
      item.comments++
      return send({ id: item.comments, body: data.body, user, created_at: item.updated_at, updated_at: item.updated_at })
    }
    if (request.method === 'POST' && path.endsWith('/issues')) {
      const created = { ...makeIssue(Math.max(...issues.map(item => item.number)) + 1), title: data.title, body: data.body, project_id: data.project || 0, updated_at: '2026-11-12T15:00:00Z' }
      issues.push(created); return send(created)
    }
    if (request.method === 'PATCH' && item) { Object.assign(item, { title: data.title, body: data.body }); return send(item) }
    return send({}, 405)
  }
  if (path.endsWith('/user')) return send(user)
  if (path.endsWith('/user/repos')) return list([repo])
  if (path.endsWith('/projects')) return list([project])
  if (path.endsWith('/milestones')) return list([milestone])
  if (path.endsWith('/labels') || path.endsWith('/timeline')) return list([])
  if (path.endsWith('/assignees')) return send([user])
  if (path.endsWith('/issues')) { issueRequests++; return failList ? send({}, 403) : list(issues.filter(item => url.searchParams.get('state') === 'all' || item.state === url.searchParams.get('state'))) }
  const number = Number(path.match(/\/issues\/(\d+)/)?.[1]), item = issues.find(item => item.number === number)
  if (path.endsWith('/comments')) {
    commentRequests++
    return list(Array.from({ length: item?.comments || 0 }, (_, index) => ({ id: index + 1, body: `新增评论 ${index + 1}`, user, created_at: item.updated_at, updated_at: item.updated_at })))
  }
  if (number) return failDetail ? send({}, 403) : send(item)
  return send(repo)
})
let vite, browser, page
const errors = []
try {
  await mkdir('test-results', { recursive: true })
  let port = 0
  await new Promise(resolve => mock.listen(0, '127.0.0.1', resolve))
  const start = async () => {
    vite = await createViteServer({ configFile: resolve('vite.web.config.ts'), server: { port, open: false }, logLevel: 'error' })
    await vite.listen()
    port = vite.httpServer.address().port
    await page.goto(`http://127.0.0.1:${vite.httpServer.address().port}`)
    await page.getByRole('button', { name: '连接 Gitea 仓库' }).waitFor()
    const result = await page.evaluate(input => window.taskflow.connect(input), { baseUrl: `http://127.0.0.1:${mock.address().port}`, username: user.login, password: 'mock-password', remember: false, selectedRepositories: [repo.full_name] })
    assert.equal(result.ok, true)
    await page.reload()
    await page.locator('.tree-node.issue').first().waitFor()
  }
  browser = await chromium.launch({ channel: 'msedge', headless: true })
  page = await browser.newPage({ viewport: { width: 1268, height: 871 } }); page.setDefaultTimeout(20000)
  page.on('pageerror', error => errors.push(error.message))
  const row = number => page.locator(`.tree-node.issue[data-issue-number="${number}"]`)
  const badge = number => row(number).locator('.issue-change-badge')
  const idle = async () => page.waitForFunction(() => !document.querySelector('.tree-panel .el-loading-mask') && !document.querySelector('.detail-panel > .el-loading-mask'))
  const refresh = async () => {
    const response = page.waitForResponse(response => response.url().endsWith('/__taskflow') && response.request().postDataJSON()?.method === 'refresh')
    await page.getByRole('button', { name: '刷新', exact: true }).click()
    await response; await idle()
  }
  const chooseTheme = async label => {
    await page.getByRole('button', { name: '主题切换', exact: true }).click()
    await page.getByRole('menuitem', { name: label, exact: true }).click()
    await page.locator('.theme-menu').waitFor({ state: 'hidden' })
  }
  const screenshot = async name => page.screenshot({ path: resolve(`test-results/issue-changes-${name}.png`), animations: 'disabled' })
  const verifyColors = async () => {
    const colors = await page.evaluate(() => [1, 4].map(number => {
      const row = document.querySelector(`.tree-node.issue[data-issue-number="${number}"]`).closest('.el-tree-node__content')
      const badge = row.querySelector('.issue-change-badge'), a = row.getBoundingClientRect(), b = badge.getBoundingClientRect()
      return { background: getComputedStyle(row).backgroundColor, accent: getComputedStyle(row).boxShadow, badgeVisible: b.right <= a.right && b.left >= a.left, height: a.height }
    }))
    assert.notEqual(colors[0].background, colors[1].background)
    for (const color of colors) { assert.notEqual(color.background, 'rgba(0, 0, 0, 0)'); assert.notEqual(color.accent, 'none'); assert.equal(color.badgeVisible, true); assert.equal(color.height, 42) }
  }
  await start(); await idle()
  assert.equal(await page.locator('.issue-change-badge').count(), 0)
  assert.equal(commentRequests, 0)
  issues[0].body = '正文已经修改'; issues[1].comments = 1; issues[2].title = '只修改标题不应标记'
  issues.push({ ...makeIssue(4), title: '新建工作内容：长标题也应完整展示新增标记而不超出目录宽度' })
  await refresh()
  assert.equal(commentRequests, 0)
  assert.equal(await badge(1).textContent(), '有变更'); assert.equal(await badge(2).textContent(), '有变更')
  assert.equal(await badge(4).textContent(), '新增'); assert.equal(await badge(3).count(), 0)
  await chooseTheme('亮色'); await verifyColors(); await screenshot('light')
  await chooseTheme('暗色'); await verifyColors(); await screenshot('dark')
  await page.setViewportSize({ width: 700, height: 700 }); await verifyColors(); await screenshot('narrow-dark')
  await page.setViewportSize({ width: 1268, height: 871 })
  await refresh(); await badge(1).waitFor(); await badge(4).waitFor()
  failDetail = true
  const failedDetail = page.waitForResponse(response => response.url().endsWith('/__taskflow') && response.request().postDataJSON()?.method === 'detail')
  await row(1).click(); await failedDetail
  await idle(); assert.equal(await badge(1).count(), 1)
  failDetail = false
  await row(1).click(); await badge(1).waitFor({ state: 'detached' })
  issues[0].body = '再次修改，自动详情加载不能清除标记'
  await refresh(); await badge(1).waitFor()
  await page.getByRole('heading', { name: issues[0].title, exact: true }).waitFor()
  // Destroy the backend instance and recreate it against the same snapshot directory.
  await page.goto('about:blank'); await vite.close(); await start(); await idle()
  await badge(1).waitFor(); await badge(2).waitFor(); await badge(4).waitFor()
  await row(2).click(); await badge(2).waitFor({ state: 'detached' })
  await refresh(); assert.equal(await badge(2).count(), 0)
  // More than 300 entries switches to the virtual tree; filters must not lose marks.
  issues.push(...Array.from({ length: 301 }, (_, index) => makeIssue(index + 10)))
  await refresh(); await page.locator('.tree-scroll.virtualized').waitFor()
  await page.locator('.search-input input').fill('自动详情')
  await row(1).waitFor(); await badge(1).waitFor()
  await page.locator('.search-input input').fill('')
  // Dated rows sort before undated rows in the virtual tree.
  issues[0].due_date = '2099-01-01'; issues[3].due_date = '2099-01-02'
  await refresh(); await row(1).waitFor(); await row(4).waitFor()
  await chooseTheme('亮色'); await verifyColors(); await screenshot('virtual-light')
  await chooseTheme('暗色'); await verifyColors(); await screenshot('virtual-dark')
  const before = issueRequests
  const allLoaded = page.waitForResponse(response => response.url().endsWith('/__taskflow') && response.request().postDataJSON()?.method === 'refresh')
  await page.locator('.state-select').click(); await page.getByRole('option', { name: '全部状态', exact: true }).click()
  await allLoaded
  await idle(); await badge(1).waitFor(); await badge(4).waitFor()
  assert.ok(issueRequests > before)
  await page.getByRole('button', { name: '连接设置', exact: true }).click()
  const settings = page.getByRole('dialog', { name: '连接 Gitea', exact: true })
  await settings.waitFor()
  const checkSettingsLayout = async stacked => {
    const layout = await settings.evaluate(element => {
      const left = element.querySelector('.connection-panel').getBoundingClientRect(), right = element.querySelector('.settings-sidebar').getBoundingClientRect()
      const dialog = element.querySelector('.el-dialog').getBoundingClientRect(), content = element.querySelector('.settings-content')
      return { left: { right: left.right, bottom: left.bottom }, right: { left: right.left, top: right.top }, bottom: dialog.bottom, height: dialog.height, viewport: innerHeight, overflow: content.scrollWidth > content.clientWidth }
    })
    if (stacked) assert.ok(layout.right.top >= layout.left.bottom)
    else { assert.ok(layout.left.right < layout.right.left); assert.ok(layout.height < 650, `Settings dialog too tall: ${layout.height}`) }
    assert.ok(layout.bottom <= layout.viewport, 'Settings footer must fit within the viewport')
    assert.equal(layout.overflow, false)
  }
  const clear = settings.getByRole('button', { name: '一键清理变更标识', exact: true })
  await clear.click({ trial: true })
  await checkSettingsLayout(false)
  failList = true
  let clearResponse = page.waitForResponse(response => response.url().endsWith('/__taskflow') && response.request().postDataJSON()?.method === 'resetIssueChanges')
  await clear.click()
  assert.equal((await (await clearResponse).json()).ok, false)
  await page.getByText(/清理未完成/).waitFor()
  assert.ok(await page.locator('.issue-change-badge').count() > 0)
  failList = false
  issues[0].body = '清理时同步到最新版本'
  issues.push({ ...makeIssue(999), updated_at: '2026-11-12T13:00:00Z' })
  clearResponse = page.waitForResponse(response => response.url().endsWith('/__taskflow') && response.request().postDataJSON()?.method === 'resetIssueChanges')
  await clear.click()
  const reset = await (await clearResponse).json()
  assert.equal(reset.ok, true)
  assert.ok(reset.data[0].snapshot.issues.some(item => item.number === 999))
  assert.equal(reset.data[0].snapshot.issues.find(item => item.number === 1).body, issues[0].body)
  await page.getByText('已同步最新未关闭清单，并清理全部变更标识。', { exact: true }).waitFor()
  assert.equal(await page.locator('.issue-change-badge').count(), 0)
  assert.ok((await page.locator('.state-select').textContent()).includes('全部状态'))
  await idle()
  await page.waitForFunction(() => !document.querySelector('.el-message'))
  await screenshot('clear-settings-dark')
  await settings.getByRole('button', { name: '完成', exact: true }).click()
  await settings.waitFor({ state: 'hidden' })
  await chooseTheme('亮色')
  await page.getByRole('button', { name: '连接设置', exact: true }).click()
  await settings.waitFor(); await clear.click({ trial: true }); await checkSettingsLayout(false); await screenshot('clear-settings-light')
  await page.setViewportSize({ width: 500, height: 700 })
  await checkSettingsLayout(true); await screenshot('clear-settings-narrow')
  await settings.getByRole('button', { name: '完成', exact: true }).click()
  await settings.waitFor({ state: 'hidden' })
  await page.setViewportSize({ width: 1268, height: 871 })
  await page.goto('about:blank'); await vite.close(); await start(); await idle()
  // Restoring the preview also reveals its row; return to the newest rows for this check.
  await page.locator('.el-tree-virtual-list').evaluate(element => { element.scrollTop = 0 })
  await row(999).waitFor()
  assert.equal(await page.locator('.issue-change-badge').count(), 0)
  // The restored all-state view reads existing marks. Only the open list observes changes.
  assert.ok((await page.locator('.state-select').textContent()).includes('全部状态'))
  await page.locator('.state-select').click()
  await page.getByRole('option', { name: '未关闭', exact: true }).click()
  await idle()
  issues[0].body = '清理后的新变化'
  await refresh(); await badge(1).waitFor()
  await row(1).click(); await badge(1).waitFor({ state: 'detached' })
  await page.getByRole('button', { name: '编辑工作说明', exact: true }).click()
  let editor = page.getByRole('region', { name: '编辑工作内容 #1', exact: true })
  await editor.getByRole('textbox', { name: '工作说明', exact: true }).fill('应用内保存的新正文')
  await editor.getByRole('button', { name: '保存', exact: true }).click()
  await editor.waitFor({ state: 'hidden' }); await idle()
  await refresh(); assert.equal(await badge(1).count(), 0)
  await page.locator('.tree-actions').getByRole('button', { name: '新建工作内容', exact: true }).click()
  editor = page.getByRole('dialog', { name: '新建工作内容', exact: true })
  await editor.locator('input').first().fill('应用内新建不应提示')
  await editor.getByRole('button', { name: '保存', exact: true }).click()
  await editor.waitFor({ state: 'hidden' })
  await page.getByRole('heading', { name: '应用内新建不应提示', exact: true }).waitFor(); await idle()
  const created = issues.at(-1)
  assert.equal(await badge(created.number).count(), 0)
  await page.locator('.comment-editor .ProseMirror').fill('应用内自己的评论')
  const synced = page.waitForResponse(response => response.url().endsWith('/__taskflow') && response.request().postDataJSON()?.method === 'issueChanges')
  await page.getByRole('button', { name: '评论', exact: true }).click(); await synced
  await refresh(); assert.equal(await badge(created.number).count(), 0)
  await page.goto('about:blank'); await vite.close(); await start(); await idle()
  await row(created.number).waitFor()
  assert.equal(await badge(created.number).count(), 0)
  created.comments++
  await refresh(); await badge(created.number).waitFor()
  const openTab = async number => {
    await row(number).click({ button: 'right' })
    await page.getByRole('menuitem', { name: '新标签页打开', exact: true }).click()
  }
  await openTab(created.number)
  await badge(created.number).waitFor({ state: 'detached' })
  const added = { ...makeIssue(created.number + 1), title: '独立标签已读测试' }
  issues.push(added)
  await refresh()
  await page.locator('.search-input input').fill(added.title)
  await badge(added.number).waitFor()
  failDetail = true
  await openTab(added.number)
  await page.getByRole('button', { name: '重试', exact: true }).waitFor()
  assert.equal(await badge(added.number).textContent(), '新增')
  failDetail = false
  await openTab(added.number)
  await badge(added.number).waitFor({ state: 'detached' })
  assert.deepEqual(errors, [])
  console.log('Issue changes smoke passed: baseline, body/comments/new, read/refresh, restart, both trees, light/dark, bulk reset, own create/edit/comment suppression and subsequent external changes.')
} catch (error) {
  await page?.screenshot({ path: resolve('test-results/issue-changes-failure.png') }).catch(() => {})
  throw error
} finally { await browser?.close(); await vite?.close(); await new Promise(resolve => mock.close(resolve)) }
