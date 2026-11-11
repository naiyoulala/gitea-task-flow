import { createServer as createHttpServer } from 'node:http'
import { createServer as createViteServer } from 'vite'
import { chromium } from 'playwright'
import { resolve } from 'node:path'
import { mkdir } from 'node:fs/promises'
import assert from 'node:assert/strict'

const user = { id: 1, login: 'webtester', full_name: 'Web 调试用户' }
const repo = { id: 1, full_name: 'team/web', name: 'web', owner: user, has_issues: true, archived: false }
const project = { id: 1, title: 'Web 调试项目', description: '', is_closed: false }
const milestone = { id: 1, title: '调试里程碑', description: '', due_on: '2026-11-13T00:00:00Z', state: 'open' }
const issue = { id: 1, number: 1, title: '浏览器调试工作内容', body: '验证同一套 Vue 页面和 API 服务。', state: 'open', project_id: 1, milestone, assignees: [user], labels: [], user, created_at: '2026-11-11T00:00:00Z', updated_at: '2026-11-11T00:00:00Z', due_date: null, content_version: 1, comments: 0, html_url: 'https://example.test/team/web/issues/1' }
const comments = []
let writes = 0
const mock = createHttpServer(async (req, res) => {
  res.setHeader('Content-Type', 'application/json'); res.setHeader('X-Total-Count', '1')
  const send = (data, status = 200) => { res.statusCode = status; res.end(JSON.stringify(data)) }
  if (req.headers.authorization !== 'Basic ' + Buffer.from('webtester:web-fixture-secret').toString('base64')) return send({}, 401)
  const path = new URL(req.url, 'http://localhost').pathname
  if (req.method !== 'GET') {
    writes++; let text = ''; for await (const chunk of req) text += chunk; const data = JSON.parse(text)
    if (path.endsWith('/comments')) { const comment = { id: comments.length + 1, body: data.body, user, created_at: new Date().toISOString(), updated_at: new Date().toISOString() }; comments.push(comment); return send(comment, 201) }
    Object.assign(issue, { title: data.title, body: data.body, project_id: data.project, content_version: issue.content_version + 1 }); return send(issue, 201)
  }
  if (path === '/api/v1/user') return send(user)
  if (path === '/api/v1/user/repos') return send([repo])
  if (path.endsWith('/projects')) return send([project])
  if (path.endsWith('/milestones')) return send([milestone])
  if (path.endsWith('/assignees')) return send([user])
  if (path.endsWith('/issues')) return send([issue])
  if (path.endsWith('/comments')) return send(comments)
  if (path.endsWith('/issues/1')) return send(issue)
  return send(repo)
})
let vite, browser
try {
  await new Promise(resolve => mock.listen(0, '127.0.0.1', resolve))
  vite = await createViteServer({ configFile: resolve('vite.web.config.ts'), server: { port: 0, open: false }, logLevel: 'error' })
  await vite.listen()
  const url = `http://127.0.0.1:${vite.httpServer.address().port}`
  const forbidden = await fetch(url + '/__taskflow', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://other.example', 'X-Taskflow-Client': 'web-dev' }, body: JSON.stringify({ method: 'config', args: [] }) })
  assert.equal(forbidden.status, 403)
  browser = await chromium.launch({ channel: 'msedge', headless: true })
  const page = await browser.newPage({ viewport: { width: 1460, height: 950 } }); page.setDefaultTimeout(20000)
  const errors = []; page.on('pageerror', e => errors.push(e.message))
  await page.goto(url)
  await page.getByRole('button', { name: '连接 Gitea 仓库' }).click()
  const dialog = page.getByRole('dialog', { name: '连接 Gitea' })
  await dialog.locator('input').nth(0).fill(`http://127.0.0.1:${mock.address().port}`)
  await dialog.locator('input').nth(1).fill('webtester')
  await dialog.locator('input[type=password]').fill('web-fixture-secret')
  assert.equal(await dialog.getByRole('checkbox').count(), 0)
  await dialog.getByRole('button', { name: '测试连接' }).click()
  await dialog.getByText(/连接成功/).waitFor()
  await dialog.getByRole('button', { name: '保存并连接' }).click()
  await page.locator('.tree-node.issue').click()
  await page.getByRole('heading', { name: '浏览器调试工作内容', exact: true }).waitFor()
  await page.getByRole('button', { name: '编辑', exact: true }).click()
  const edit = page.getByRole('dialog', { name: /编辑工作内容/ })
  await edit.locator('input').first().fill('Web 模式编辑已验证')
  await edit.getByRole('button', { name: '保存工作内容' }).click()
  await page.getByRole('heading', { name: 'Web 模式编辑已验证', exact: true }).waitFor()
  await page.locator('.comment-editor textarea').fill('Web 模式评论已验证')
  await page.getByRole('button', { name: '发表评论', exact: true }).click()
  await page.locator('.comment').getByText('Web 模式评论已验证').waitFor()
  assert.equal(writes, 2)
  assert.deepEqual(await page.evaluate(() => ({ local: localStorage.length, session: sessionStorage.length, node: typeof window.require })), { local: 0, session: 0, node: 'undefined' })
  await mkdir('test-results', { recursive: true }); await page.screenshot({ path: resolve('test-results/web-workspace.png') })
  await page.reload(); await page.locator('.tree-node.issue').waitFor()
  await page.getByRole('button', { name: '退出登录', exact: true }).click()
  await page.getByRole('button', { name: '连接 Gitea 仓库' }).waitFor()
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({ mode: 'web-dev', login: true, tree: true, editing: true, comments: true, reload: true, logout: true, crossOriginBlocked: true, browserStorageEmpty: true, rendererErrors: errors }, null, 2))
} finally { await browser?.close(); await vite?.close(); await new Promise(resolve => mock.close(resolve)) }
