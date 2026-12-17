import { createServer as createHttpServer } from 'node:http'
import { createServer as createViteServer } from 'vite'
import { chromium, _electron as electron } from 'playwright'
import electronPath from 'electron'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { resolve } from 'node:path'
import { mkdir, mkdtemp, readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { checkRefreshShortcut } from './refresh-shortcut-check.mjs'
import { captureElectronWindow } from './electron-screenshot.mjs'

const user = { id: 1, login: 'webtester', full_name: 'Web 调试用户' }
const pinyinUser = { id: 2, login: 'fixture-person', full_name: '倪加奇' }
const repo = { id: 1, full_name: 'team/web', name: 'web', owner: user, has_issues: true, archived: false }
const project = { id: 1, title: 'Web 调试项目', description: '', is_closed: false }
const milestone = { id: 1, title: '2026-11-20', description: '', due_on: '2026-11-13T00:00:00Z', state: 'open' }
const pastMilestone = { ...milestone, id: 2, title: '2026-11-06', due_on: '2026-11-06T00:00:00Z', state: 'closed' }
const milestones = [milestone, pastMilestone]
const issue = { id: 1, number: 1, title: '浏览器调试工作内容', body: '验证同一套 Vue 页面和 API 服务。', state: 'open', project_id: 1, milestone, assignees: [user], labels: [], user, created_at: '2026-11-11T00:00:00Z', updated_at: '2026-11-11T00:00:00Z', due_date: null, content_version: 1, comments: 0, html_url: 'https://example.test/team/web/issues/1' }
issue.labels = [{ id: 1, name: '待验收', color: 'abcdef' }, { id: 2, name: '接口', color: '123456' }, { id: 3, name: '高优先级', color: 'ff0000' }]
const labels = [...issue.labels, { id: 4, name: '已验证', color: '00aa00' }]
issue.due_date = '2026-12-01T00:00:00Z'
const otherProject = { ...project, id: 2, title: '另一个项目' }
const emptyGroups = process.argv.includes('--empty-groups')
if (emptyGroups) milestones.push({ ...milestone, id: 3, title: '空里程碑' })
const otherIssue = { ...issue, id: 2, number: 2, title: '右键操作目标', project_id: 2, comments: 1, due_date: '2026-11-10T00:00:00Z' }
const issues = [issue, otherIssue, { ...issue, id: 3, number: 3, title: '未分配工作', project_id: 0, milestone: pastMilestone, assignees: null, labels: [] }]
const secondIssue = { ...issue, title: '第二仓库同编号工作', html_url: 'https://example.test/team/other/issues/1' }
const comments = []
const changes = [
  { id: 1001, type: 'milestone', milestone },
  { id: 1002, type: 'assignees', assignee: user },
  { id: 1003, type: 'assignees', assignee: pinyinUser },
  { id: 1004, type: 'project', project_id: project.id }
].map((event, index) => ({ body: '', user, created_at: `2026-11-11T01:0${index}:00Z`, updated_at: '2026-11-11T01:03:00Z', ...event }))
let failTimeline = false
const imageFiles = new Map()
const commentFiles = new Map()
let failNextImage = false
let uploadedFileId = 10000
let failDeleteAsset
let writes = 0
let issueReads = 0
let failNextLabels = false
const issueQueries = []
const issueRangeQueries = []
const mock = createHttpServer(async (req, res) => {
  res.setHeader('Content-Type', 'application/json'); res.setHeader('X-Total-Count', '1')
  const send = (data, status = 200) => { res.statusCode = status; res.end(JSON.stringify(data)) }
  if (req.headers.authorization !== 'Basic ' + Buffer.from('webtester:web-fixture-secret').toString('base64')) return send({}, 401)
  const path = new URL(req.url, 'http://localhost').pathname
  if (path.startsWith('/api/v1/repos/team/other')) {
    if (req.method === 'PATCH' && path.endsWith('/issues/1')) {
      const chunks = []; for await (const chunk of req) chunks.push(chunk)
      const data = JSON.parse(Buffer.concat(chunks).toString())
      if (data.content_version !== secondIssue.content_version) return send({}, 409)
      Object.assign(secondIssue, data, {
        project_id: data.project ?? secondIssue.project_id,
        milestone: data.milestone === undefined ? secondIssue.milestone : data.milestone === milestone.id ? milestone : null,
        assignees: data.assignees === undefined ? secondIssue.assignees : data.assignees.map(login => ({ ...user, login })),
        labels: data.labels === undefined ? secondIssue.labels : labels.filter(label => data.labels.includes(label.id))
      }); secondIssue.content_version++; return send(secondIssue)
    }
    if (req.method !== 'GET') return send({}, 405)
    if (path.endsWith('/issues/1')) return send(secondIssue)
    if (path.endsWith('/issues/1/assets')) return send(secondIssue.assets || [])
    if (path.endsWith('/issues')) return send([secondIssue])
    if (path.endsWith('/projects')) return send([project])
    if (path.endsWith('/milestones')) return send([milestone])
    if (path.endsWith('/assignees')) return send([user])
    if (path.endsWith('/comments')) {
      res.setHeader('X-Total-Count', '2')
      const participant = process.argv.includes('--mentions') ? { id: 3, login: 'commenter_only', full_name: '讨论成员' } : pinyinUser
      return send([user, participant].map(author => ({ id: author.id, user: author, body: author.login, created_at: secondIssue.created_at, updated_at: secondIssue.updated_at })))
    }
    if (path.endsWith('/collaborators/webtester')) return send({}, 404)
    if (path.endsWith('/labels') || path.endsWith('/teams') || path.endsWith('/timeline')) return send([])
    return send({ ...repo, id: 2, full_name: 'team/other', name: 'other', owner: pinyinUser })
  }
  if (req.method === 'GET' && path.startsWith('/attachments/')) {
    const file = imageFiles.get(path.split('/').at(-1)) || commentFiles.get(path.split('/').at(-1))
    if (!file) return send({}, 404)
    await file.beforeSend?.()
    if (file.downloadName) {
      file.downloads = (file.downloads || 0) + 1
      res.setHeader('Content-Disposition', `attachment; filename="${file.downloadName}"`)
    }
    res.setHeader('Content-Type', file.type); res.end(file.bytes); return
  }
  const commentAssetsPath = path.match(/\/issues\/comments\/(\d+)\/assets(?:\/(\d+))?$/)
  if (commentAssetsPath) {
    const comment = comments.find(item => item.id === Number(commentAssetsPath[1]))
    if (!comment) return send({}, 404)
    if (req.method === 'GET') return send(comment.assets || [])
    if (req.method === 'DELETE') {
      comment.assets = comment.assets.filter(asset => asset.id !== Number(commentAssetsPath[2]))
      return send(null, 204)
    }
  }
  if (req.method === 'GET' && path.endsWith('/assets')) return send([...imageFiles.values()].filter(file => file.repo !== 'team/other' && path.endsWith(`/issues/${file.number}/assets`)).map(file => file.attachment))
  const issueAssetPath = path.match(/\/issues\/(\d+)\/assets\/(\d+)$/)
  if (req.method === 'DELETE' && issueAssetPath) {
    const file = [...imageFiles.values()].find(file => file.number === Number(issueAssetPath[1]) && file.attachment.id === Number(issueAssetPath[2]))
    if (!file) return send({}, 404)
    if (failDeleteAsset === file.attachment.id) { failDeleteAsset = undefined; return send({}, 500) }
    imageFiles.delete(file.attachment.uuid)
    return send(null, 204)
  }
  if (req.method !== 'GET') {
    writes++
    const chunks = []; for await (const chunk of req) chunks.push(chunk)
    const raw = Buffer.concat(chunks)
    if (path.endsWith('/assets')) {
      const request = new Request('http://localhost', { method: 'POST', headers: { 'Content-Type': req.headers['content-type'] }, body: raw })
      const file = (await request.formData()).get('attachment')
      if (failNextImage === true || failNextImage === file.name) { failNextImage = false; return send({}, 403) }
      const id = ++uploadedFileId
      const uuid = `12345678-1234-1234-1234-${String(id).padStart(12, '0')}`
      const attachment = { id, uuid, name: file.name, size: file.size, browser_download_url: `http://127.0.0.1:${mock.address().port}/attachments/${uuid}` }
      const stored = { attachment, bytes: Buffer.from(await file.arrayBuffer()), type: file.type }
      if (commentAssetsPath) {
        const owner = comments.find(item => item.id === Number(commentAssetsPath[1]))
        owner.assets = [...(owner.assets || []), attachment]
        commentFiles.set(uuid, stored)
      } else {
        const number = Number(path.match(/issues\/(\d+)/)[1])
        imageFiles.set(uuid, { ...stored, number })
        // Gitea calls ChangeContent when attaching a file, even if the body is unchanged.
        issues.find(item => item.number === number).content_version++
      }
      return send(attachment, 201)
    }
    const data = raw.length ? JSON.parse(raw.toString()) : {}
    if (path === '/api/v1/repos/team/web/milestones' && req.method === 'POST') {
      const created = { ...data, id: milestones.length + 1, state: 'open' }; milestones.push(created); return send(created, 201)
    }
    if (path === '/api/v1/repos/team/web/labels' && req.method === 'POST') {
      const label = { ...data, id: labels.length + 1 }; labels.push(label); return send(label, 201)
    }
    if (/^\/api\/v1\/repos\/team\/web\/labels\/\d+$/.test(path) && req.method === 'PATCH') {
      const label = labels.find(item => item.id === Number(path.split('/').at(-1)))
      if (!label) return send({}, 404)
      Object.assign(label, data)
      for (const item of issues) item.labels = item.labels.map(value => value.id === label.id ? label : value)
      return send(label)
    }
    const commentPath = path.match(/\/issues\/comments\/(\d+)$/)
    if (commentPath) {
      const index = comments.findIndex(comment => comment.id === Number(commentPath[1]))
      if (index < 0) return send({}, 404)
      if (req.method === 'PATCH') {
        Object.assign(comments[index], { body: data.body, updated_at: new Date().toISOString() })
        return send(comments[index])
      }
      if (req.method === 'DELETE') { comments.splice(index, 1); return send(null, 204) }
      return send({}, 405)
    }
    if (path.endsWith('/comments')) { const comment = { id: comments.length + 1, body: data.body, user, created_at: new Date().toISOString(), updated_at: new Date().toISOString() }; comments.push(comment); return send(comment, 201) }
    if (path.endsWith('/labels') && req.method === 'PUT') {
      if (failNextLabels) { failNextLabels = false; return send({}, 403) }
      const target = issues.find(item => path.endsWith(`/issues/${item.number}/labels`))
      if (!target) return send({}, 404)
      target.labels = labels.filter(label => data.labels.includes(label.id)); return send(target.labels)
    }
    if (req.method === 'POST' && path.endsWith('/issues')) {
      const assignees = data.assignees.map(login => [user, pinyinUser].find(person => person.login === login))
      const created = { ...issue, title: data.title, body: data.body, id: issues.length + 1, number: issues.length + 1, project_id: data.project, milestone: data.milestone ? milestone : null, assignees, labels: labels.filter(label => data.labels.includes(label.id)), comments: 0, content_version: 1, due_date: data.due_date || null }
      issues.push(created); return send(created, 201)
    }
    const target = issues.find(item => path.endsWith(`/issues/${item.number}`))
    if (!target) return send({}, 404)
    if (data.content_version !== undefined && data.content_version !== target.content_version) return send({}, 409)
    if (target.number === 1 && data.state && data.state !== target.state) changes.push({ id: 1000 + changes.length + 1, type: data.state === 'closed' ? 'close' : 'reopen', body: '', user, created_at: new Date().toISOString(), updated_at: new Date().toISOString() })
    Object.assign(target, data)
    if (data.unset_due_date) target.due_date = null
    if ('project' in data) target.project_id = data.project
    if ('milestone' in data) target.milestone = [milestone, pastMilestone].find(item => item.id === data.milestone) || null
    if ('assignees' in data) target.assignees = data.assignees.map(login => [user, pinyinUser].find(person => person.login === login))
    target.content_version++; return send(target)
  }
  if (path === '/api/v1/user') return send(user)
  if (path === '/api/v1/user/repos') { res.setHeader('X-Total-Count', '2'); return send([repo, { ...repo, id: 2, full_name: 'team/other', name: 'other' }]) }
  if (path.endsWith('/projects')) {
    const list = [project, { ...project, id: 99, title: '已关闭测试项目', is_closed: true }, otherProject]
    if (emptyGroups) list.push({ ...project, id: 100, title: '空项目' })
    res.setHeader('X-Total-Count', String(list.length)); return send(list)
  }
  if (path.endsWith('/milestones')) { res.setHeader('X-Total-Count', String(milestones.length)); return send(milestones) }
  if (path.endsWith('/assignees')) { res.setHeader('X-Total-Count', '2'); return send([user, pinyinUser]) }
  if (/\/labels\/\d+$/.test(path)) return send(labels.find(item => item.id === Number(path.split('/').at(-1))))
  if (path.endsWith('/labels')) { res.setHeader('X-Total-Count', String(labels.length)); return send(labels) }
  if (path.endsWith('/issues')) {
    const params = new URL(req.url, 'http://localhost').searchParams
    const state = params.get('state'); issueQueries.push(state)
    const since = params.get('since'), before = params.get('before'); issueRangeQueries.push({ since, before })
    const filtered = issues.filter(item => (state === 'all' || item.state === state) && (!since || Date.parse(item.updated_at) >= Date.parse(since)) && (!before || Date.parse(item.updated_at) <= Date.parse(before)))
    res.setHeader('X-Total-Count', String(filtered.length)); return send(filtered)
  }
  if (path.endsWith('/timeline')) {
    if (failTimeline) return send({}, 500)
    const history = path.endsWith('/issues/1/timeline') ? [...changes, ...comments.map(comment => ({ ...comment, type: 'comment' }))] : []
    const page = Number(new URL(req.url, 'http://localhost').searchParams.get('page') || 1)
    res.setHeader('X-Total-Count', String(history.length))
    return send(history.slice((page - 1) * 2, page * 2))
  }
  if (path.endsWith('/issues/2/comments')) return send([{ id: 88, user, body: '现场联调成功。\n\n[返回需求](./1)', assets: [{ id: 31, name: 'pumpSensorHistory.csv' }], created_at: issue.created_at, updated_at: issue.updated_at }])
  if (path.endsWith('/comments')) { res.setHeader('X-Total-Count', String(comments.length)); return send(comments) }
  const target = issues.find(item => path.endsWith(`/issues/${item.number}`))
  if (target === issue) issueReads++
  if (target) return send(target)
  return send(repo)
})
const desktop = process.argv.includes('--electron')
const plainHttp = process.argv.includes('--http')
const mode = desktop ? 'electron' : plainHttp ? 'production-http' : 'web-dev'
let vite, server, application, browser, page
const output = resolve('test-results', mode === 'web-dev' ? '' : mode)
async function verifyImagePreview(image) {
  await image.click()
  const viewer = page.locator('.el-image-viewer__wrapper')
  const preview = viewer.locator('img')
  await preview.waitFor()
  assert.equal(await preview.getAttribute('src'), await image.getAttribute('src'))
  const width = () => preview.evaluate(el => el.getBoundingClientRect().width)
  const initialWidth = await width()
  await viewer.locator('.el-image-viewer__actions .el-icon').nth(1).click()
  await page.waitForFunction(w => document.querySelector('.el-image-viewer__img').getBoundingClientRect().width > w, initialWidth)
  await viewer.locator('.el-image-viewer__actions .el-icon').first().click()
  await page.waitForFunction(w => document.querySelector('.el-image-viewer__img').getBoundingClientRect().width <= w, initialWidth)
  await page.keyboard.press('Escape')
  await viewer.waitFor({ state: 'hidden' })
}
async function screenshot(name, target = page) {
  const path = resolve(output, name)
  if (application) await captureElectronWindow(application, path)
  else await target.screenshot({ path, animations: 'disabled' })
}
async function downloadFromMenu(link) {
  await link.hover()
  await link.locator('..').getByRole('button', { name: '下载', exact: true }).click()
}
async function verifyWebAttachmentSave(link, filename, bytes) {
  const workspaceUrl = page.url()
  const opened = []
  const onPopup = popup => opened.push(popup)
  page.on('popup', onPopup)
  const transfers = []
  const record = request => {
    if (request.url().endsWith('/__taskflow') && request.postDataJSON()?.method === 'downloadIssueAttachment') transfers.push(request)
  }
  page.on('request', record)
  await page.evaluate(() => {
    window.originalPicker = Object.getOwnPropertyDescriptor(window, 'showSaveFilePicker')
    window.pickerCalls = []
    window.savedBytes = []
    Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: async options => {
      window.pickerCalls.push(options.suggestedName)
      if (window.pickerCalls.length === 1) throw new DOMException('取消', 'AbortError')
      return { createWritable: async () => new WritableStream({ write: chunk => { window.savedBytes.push(...chunk) } }) }
    } })
  })
  try {
    await downloadFromMenu(link)
    assert.deepEqual(await page.evaluate(() => window.pickerCalls), [filename])
    assert.equal(transfers.length, 0)
    await downloadFromMenu(link)
    await page.waitForFunction(size => window.savedBytes.length === size, bytes.length)
    assert.deepEqual(Buffer.from(await page.evaluate(() => window.savedBytes)), bytes)
    assert.equal(transfers.length, 1)
    await page.evaluate(() => Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined }))
    await downloadFromMenu(link)
    const prompt = page.getByRole('dialog', { name: '保存附件' })
    await prompt.getByRole('button', { name: '取消' }).click()
    assert.equal(transfers.length, 1)
    await downloadFromMenu(link)
    assert.equal(await prompt.getByRole('textbox').inputValue(), filename)
    const renamed = '另存-' + filename
    await prompt.getByRole('textbox').fill(renamed)
    const [download] = await Promise.all([page.waitForEvent('download'), prompt.getByRole('button', { name: '保存', exact: true }).click()])
    assert.equal(download.suggestedFilename(), renamed)
    assert.deepEqual(await readFile(await download.path()), bytes)
    assert.equal(page.url(), workspaceUrl)
    assert.deepEqual(opened.map(popup => popup.url()), [])
  } finally {
    page.off('request', record)
    page.off('popup', onPopup)
    await page.evaluate(() => {
      delete window.showSaveFilePicker
      if (window.originalPicker) Object.defineProperty(window, 'showSaveFilePicker', window.originalPicker)
      delete window.originalPicker; delete window.savedBytes; delete window.pickerCalls
    })
  }
}
async function runWorkflows() {
  await new Promise(resolve => mock.listen(0, '127.0.0.1', resolve))
  const issueBase = `http://127.0.0.1:${mock.address().port}/team/web/issues/`
  const previewUuid = 'af200000-0000-4000-8000-000000000002'
  const previewBytes = await readFile(resolve('src/renderer/public/icon.png'))
  const previewImage = { id: 92, name: 'gateway_exception_log.png', uuid: previewUuid, size: previewBytes.length,
    browser_download_url: `http://127.0.0.1:${mock.address().port}/attachments/${previewUuid}` }
  imageFiles.set(previewUuid, { attachment: previewImage, type: 'image/png', bytes: previewBytes, number: 2 })
  issue.body += `\n\n[关联工作](${issueBase}2)`
  otherIssue.html_url = issueBase + '2'
  otherIssue.body = `查看原始需求。\n\n![image.png](/attachments/${previewUuid})`
  if (process.argv.includes('--attachment-edit')) {
    issue.html_url = issueBase + '1'
    issue.body = ''
    for (const [id, name] of [[51, '清单.csv'], [52, '说明.pdf'], [53, '评论上传.txt'], [54, '原生评论.zip']]) {
      const uuid = 'af200000-0000-4000-8000-' + String(id).padStart(12, '0')
      const attachment = { id, name, uuid, size: 4, browser_download_url: new URL('/attachments/' + uuid, issueBase).href }
      if (id !== 54) imageFiles.set(uuid, { attachment, number: 1, bytes: Buffer.from('body'), type: 'application/octet-stream' })
      else {
        commentFiles.set(uuid, { bytes: Buffer.from('note'), type: 'application/octet-stream' })
        comments.push({ id: 95, user, body: '请查收 [文件](/attachments/af200000-0000-4000-8000-000000000053)', assets: [attachment], created_at: issue.created_at, updated_at: issue.updated_at })
      }
    }
    issue.comments = 1
  }
  await mkdir(output, { recursive: true })
  let url
  if (desktop) {
    const env = { ...process.env, TASKFLOW_USER_DATA: await mkdtemp(resolve('test-results/electron-workflows-')), TASKFLOW_TEST_HIDE: '1' }
    delete env.ELECTRON_RUN_AS_NODE
    delete env.ELECTRON_RENDERER_URL
    application = await electron.launch({
      executablePath: electronPath,
      args: ['--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '.'],
      env
    })
    page = await application.firstWindow()
    // Hidden test windows still need animation frames for Playwright actionability checks.
    await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setBackgroundThrottling(false))
    await page.setViewportSize({ width: 1460, height: 950 })
  } else {
    let port
    if (plainHttp) {
      const reservation = createHttpServer()
      await new Promise(resolve => reservation.listen(0, '127.0.0.1', resolve))
      port = reservation.address().port
      await new Promise(resolve => reservation.close(resolve))
      server = spawn(process.execPath, ['out/web/server.mjs'], { windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'], env: {
        ...process.env, HOST: '127.0.0.1', PORT: String(port), TASKFLOW_PUBLIC_ORIGIN: `http://work.test:${port}`,
        TASKFLOW_GITEA_URLS: `http://127.0.0.1:${mock.address().port}`
      } })
      await Promise.race([once(server.stdout, 'data'), once(server, 'exit').then(() => { throw new Error('Web 服务提前退出') })])
    } else {
      vite = await createViteServer({ configFile: resolve('vite.web.config.ts'), server: { port: 0, open: false }, logLevel: 'error' })
      await vite.listen()
      port = vite.httpServer.address().port
    }
    url = `http://${plainHttp ? 'work.test' : '127.0.0.1'}:${port}`
    const forbidden = await fetch(`http://127.0.0.1:${port}/__taskflow`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://other.example', 'X-Taskflow-Client': 'web' }, body: JSON.stringify({ method: 'config', args: [] }) })
    assert.equal(forbidden.status, 403)
    browser = await chromium.launch({ channel: 'msedge', headless: true, args: plainHttp ? ['--host-resolver-rules=MAP work.test 127.0.0.1', '--no-proxy-server'] : [] })
    page = await browser.newPage({ viewport: { width: 1460, height: 950 } })
  }
  page.setDefaultTimeout(20000)
  await page.clock.setFixedTime(new Date('2026-11-11T12:00:00+08:00'))
  const errors = []; page.on('pageerror', e => errors.push(e.message))
  await page.emulateMedia({ colorScheme: 'light' })
  if (desktop) {
    await page.getByRole('button', { name: '连接 Gitea 仓库' }).waitFor()
    await page.reload()
  } else await page.goto(url)
  if (plainHttp) assert.equal(await page.evaluate(() => window.isSecureContext), false)
  const expectTheme = async theme => page.locator(`html[data-theme="${theme}"]`).waitFor()
  const chooseTheme = async label => {
    await page.getByRole('button', { name: '主题切换', exact: true }).click()
    await page.getByRole('menuitem', { name: label, exact: true }).click()
    await page.locator('.theme-menu').waitFor({ state: 'hidden' })
  }
  await expectTheme('light')
  await chooseTheme('暗色'); await expectTheme('dark')
  await page.getByRole('button', { name: '连接 Gitea 仓库' }).click()
  const dialog = page.getByRole('dialog', { name: '连接 Gitea' })
  await dialog.locator('input').nth(0).fill(`http://127.0.0.1:${mock.address().port}`)
  await dialog.locator('input').nth(1).fill('webtester')
  await dialog.locator('input[type=password]').fill('web-fixture-secret')
  assert.equal(await dialog.getByRole('checkbox', { name: /记住密码/ }).isChecked(), false)
  await dialog.getByRole('button', { name: '测试连接' }).click()
  await dialog.getByText(/连接成功/).waitFor()
  assert.equal(await dialog.getByRole('button', { name: '保存并连接' }).isDisabled(), true)
  await dialog.getByText('选择本次使用的仓库', { exact: true }).click()
  await page.getByRole('option', { name: 'team/web', exact: true }).click()
  if (process.argv.includes('--batch') || process.argv.includes('--attachment-preview') || process.argv.includes('--mentions')) await page.getByRole('option', { name: 'team/other', exact: true }).click()
  await screenshot('login-repository.png')
  await dialog.getByRole('button', { name: '保存并连接' }).click()
  const firstIssue = page.locator('.tree-node.issue[data-issue-number="1"]')
  if (emptyGroups) {
    await firstIssue.click()
    const toggle = page.getByRole('button', { name: '显示空项目和空里程碑' })
    const multi = page.getByRole('button', { name: '多选模式' })
    const emptyProject = page.locator('.tree-node.project[title="空项目"]')
    const emptyBranch = emptyProject.locator('xpath=ancestor::*[@role="treeitem"][1]')
    const emptyMilestones = page.locator('.tree-node.milestone[title="空里程碑"]')
    const emptyMilestone = emptyBranch.locator('.tree-node.milestone[title="空里程碑"]')
    const projectMilestones = emptyBranch.locator('.tree-node.milestone')
    const panel = page.locator('.tree-panel')
    assert.equal(await toggle.evaluate(el => el.nextElementSibling?.getAttribute('aria-label')), '多选模式')
    assert.equal(await toggle.getAttribute('aria-pressed'), 'false')
    assert.equal(await emptyProject.count(), 0)
    assert.equal(await emptyMilestones.count(), 0)
    const draft = page.locator('.comment-editor .ProseMirror')
    await draft.fill('保留评论草稿')
    const queries = issueQueries.length
    await toggle.click()
    await emptyProject.waitFor()
    await emptyMilestone.waitFor()
    assert.equal(await emptyMilestones.count(), 4)
    assert.equal(await page.locator(`.tree-node.milestone[title="${milestone.title}"]`).count(), 4)
    assert.equal(await projectMilestones.count(), 2)
    assert.deepEqual(await projectMilestones.locator('.tree-count').allTextContents(), ['0', '0'])
    assert.equal(await emptyProject.locator('.tree-count').innerText(), '0')
    assert.equal(await emptyMilestone.locator('.tree-count').innerText(), '0')
    assert.equal(await page.locator('.tree-node.issue').count(), 3)
    assert.equal(await draft.textContent(), '保留评论草稿')
    assert.equal(issueQueries.length, queries)
    await draft.fill('')
    await page.mouse.move(5, 5)
    await screenshot('empty-groups.png', panel)
    const bottomIssue = panel.locator('.tree-node.issue[data-issue-number="3"]')
    await bottomIssue.click()
    const scroll = panel.locator('.tree-scroll')
    await scroll.evaluate(el => { el.style.maxHeight = '115px'; el.scrollTop = 0 })
    await panel.getByRole('button', { name: '一键折叠' }).click()
    await bottomIssue.waitFor({ state: 'hidden' })
    await panel.getByRole('button', { name: '定位当前工作' }).click()
    await panel.locator('.is-current:focus .tree-node.issue[data-issue-number="3"]').waitFor({ timeout: 5000 })
    await bottomIssue.evaluate(el => el.closest('.el-tree-node__content').getAnimations().find(a => a.id === 'locate-current-issue').finished)
    assert.ok(await bottomIssue.evaluate(el => {
      const bounds = el.closest('.tree-scroll').getBoundingClientRect(), row = el.getBoundingClientRect()
      return row.top >= bounds.top && row.bottom <= bounds.bottom
    }))
    await scroll.evaluate(el => el.style.removeProperty('max-height'))
    await panel.getByRole('button', { name: '一键展开' }).click()
    await firstIssue.click()
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await panel.getByRole('button', { name: '定位当前工作' }).click()
    await panel.locator('.is-current:focus .tree-node.issue[data-issue-number="1"]').waitFor({ timeout: 5000 })
    assert.ok(await firstIssue.evaluate(el => {
      const animation = el.closest('.el-tree-node__content').getAnimations().find(a => a.id === 'locate-current-issue')
      return new Set(animation.effect.getKeyframes().map(frame => frame.boxShadow)).size === 1
    }))
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await page.getByRole('separator', { name: '调整工作目录宽度' }).press('Home')
    await multi.click()
    assert.ok(await emptyMilestone.getByRole('checkbox').isDisabled())
    assert.ok(await panel.locator('.panel-heading').evaluate(el => el.scrollWidth <= el.clientWidth &&
      el.firstElementChild.getBoundingClientRect().right <= el.lastElementChild.getBoundingClientRect().left))
    await multi.click()
    await page.reload()
    await emptyProject.waitFor()
    assert.equal(await toggle.getAttribute('aria-pressed'), 'true')
    await page.locator('.milestone-select').click()
    await page.getByRole('option', { name: '空里程碑', exact: true }).click()
    await page.keyboard.press('Escape')
    await emptyMilestone.waitFor()
    assert.equal(await page.locator('.tree-node.issue').count(), 0)
    assert.equal(await emptyMilestones.count(), 4)
    assert.equal(await page.locator('.tree-node.milestone').count(), 4)
    await toggle.click()
    await emptyMilestone.waitFor({ state: 'hidden' })
    assert.equal(await page.locator('.tree-node.issue').count(), 0)
    await page.getByRole('button', { name: '清除所有筛选' }).click()
    await firstIssue.waitFor()
    await toggle.click()
    await panel.locator('.tree-project-filter .el-select').click()
    await page.getByRole('option', { name: '空项目', exact: true }).click()
    await page.keyboard.press('Escape')
    await emptyProject.waitFor()
    assert.equal(await panel.locator('.tree-node.project').count(), 1)
    assert.equal(await projectMilestones.count(), 2)
    await toggle.click()
    await emptyProject.waitFor({ state: 'hidden' })
    assert.equal(await panel.locator('.tree-node.issue').count(), 0)
    await toggle.click()
    await emptyProject.waitFor()
    await page.getByRole('button', { name: '清除所有筛选' }).click()
    await firstIssue.waitFor()
    assert.equal(await toggle.getAttribute('aria-pressed'), 'false')
    assert.equal(writes, 0)
    assert.deepEqual(errors, [])
    console.log('Empty projects and milestones passed: filtering, persistence, narrow panel, counts and draft preservation.')
    return
  }
  if (process.argv.includes('--mentions')) {
    const { checkMentions } = await import('./mention-check.mjs')
    await page.locator('.tree-node.issue[data-repo="team/web"][data-issue-number="1"]').click()
    await checkMentions({ page, issue, comments, screenshot, output })
    assert.deepEqual(errors, [])
    console.log('Mentions passed: issue body, comments, inline editing, visual/source, keyboard and mouse.')
    return
  }
  if (process.argv.includes('--attachment-preview')) {
    const { checkAttachmentPreview } = await import('./attachment-preview-check.mjs')
    await checkAttachmentPreview({ page, application, base: issueBase, issue, secondIssue, imageFiles, comments, chooseTheme, screenshot, downloadFromMenu, verifySave: verifyWebAttachmentSave })
    assert.deepEqual(errors, [])
    console.log('Attachment preview, download, tab reuse, source restoration and session isolation passed.')
    return
  }
  if (process.argv.includes('--markdown-theme')) {
    await firstIssue.click()
    const body = page.locator('.detail-scroll > .markdown')
    const sample = '## 标题\n\n正文 **粗体**\n\n- 列表\n\n> 引用\n\n[链接](https://example.test)'
    const readStyles = surface => surface.evaluate(root =>
      ['h2', 'p', 'strong', 'li', 'blockquote', 'a'].map(selector => {
        const style = getComputedStyle(root.querySelector(selector))
        return [selector, style.color, style.fontFamily, style.fontSize, style.fontWeight, style.lineHeight]
      }))
    await page.getByRole('button', { name: '编辑工作说明', exact: true }).click()
    const inline = page.getByRole('region', { name: '编辑工作内容 #1' })
    await inline.getByRole('button', { name: '源码', exact: true }).click()
    await inline.getByRole('textbox').fill(sample)
    await inline.getByRole('button', { name: '保存', exact: true }).click()
    await body.locator('h2').waitFor()
    for (const theme of ['亮色', '暗色']) {
      await chooseTheme(theme)
      const expected = await readStyles(body)
      if (theme === '亮色') assert.equal(expected[1][1], 'rgb(0, 0, 0)')
      await page.getByRole('button', { name: '新建工作内容', exact: true }).click()
      const create = page.getByRole('dialog', { name: '新建工作内容' })
      await create.getByRole('button', { name: '源码', exact: true }).click()
      await create.locator('.md-source').fill(sample)
      await create.getByRole('button', { name: '可视化编辑', exact: true }).click()
      assert.deepEqual(await readStyles(create.locator('.ProseMirror')), expected)
      await create.getByRole('button', { name: '预览', exact: true }).click()
      assert.deepEqual(await readStyles(create.locator('.md-preview .markdown')), expected)
      await create.getByRole('button', { name: '取消', exact: true }).click()
      await page.getByRole('dialog', { name: '未保存的修改' }).getByRole('button', { name: '放弃修改' }).click()
      await create.waitFor({ state: 'hidden' })
    }
    assert.deepEqual(errors, [])
    console.log('Markdown typography matched across all three surfaces in both themes.')
    return
  }
  if (process.argv.includes('--filter-highlight')) {
    await firstIssue.first().waitFor()
    const milestonePicker = page.locator('.milestone-select')
    const projectPicker = page.locator('.tree-project-filter .el-select')
    const glows = picker => picker.locator('.el-select__wrapper').evaluate(el => getComputedStyle(el).filter.includes('drop-shadow('))
    for (const theme of ['亮色', '暗色']) {
      await chooseTheme(theme)
      assert.equal(await glows(page.locator('.state-select')), false)
      const mine = page.locator('.only-mine-filter')
      await mine.click()
      assert.equal(await mine.evaluate(el => getComputedStyle(el).filter), 'none')
      assert.equal(await glows(page.locator('.assignee-select')), false)
      assert.notEqual(await page.locator('.assignee-select').evaluate(el => getComputedStyle(el).boxShadow), 'none')
      await page.waitForFunction(() => {
        const name = document.querySelector('.assignee-select .is-disabled .el-select__tags-text')
        return name && getComputedStyle(name).color === getComputedStyle(document.documentElement).color
      })
      await mine.click()
      for (const [picker, option] of [[milestonePicker, milestone.title], [projectPicker, project.title]]) {
        assert.equal(await glows(picker), false)
        await picker.click()
        await page.getByRole('option', { name: option, exact: true }).click()
        await page.keyboard.press('Escape')
        assert.equal(await glows(picker), true)
      }
      for (const picker of [milestonePicker, projectPicker]) {
        await picker.hover()
        await picker.locator('.el-select__clear').click()
        assert.equal(await glows(picker), false)
      }
    }
    assert.deepEqual(errors, [])
    console.log('Filter highlights passed in light and dark themes.')
    return
  }
  if (process.argv.includes('--attachment-edit')) {
    await firstIssue.click()
    const issueAttachments = page.getByRole('list', { name: '正文附件', exact: true })
    await issueAttachments.getByRole('link', { name: '清单.csv' }).waitFor()
    if (!desktop) {
      await verifyWebAttachmentSave(issueAttachments.getByRole('link', { name: '清单.csv' }), '清单.csv', Buffer.from('body'))
      await verifyWebAttachmentSave(page.getByRole('list', { name: '评论附件' }).getByRole('link', { name: '原生评论.zip' }), '原生评论.zip', Buffer.from('note'))
    }
    const editBody = page.getByRole('button', { name: '编辑工作说明' })
    const editor = page.getByRole('region', { name: '编辑工作内容 #1' })
    const remove = (region, name) => region.getByRole('button', { name: '删除附件 ' + name, exact: true }).click()
    await editBody.click()
    await remove(editor, '清单.csv')
    await editor.getByRole('button', { name: '取消', exact: true }).click()
    await issueAttachments.getByRole('link', { name: '清单.csv' }).waitFor()
    await editBody.click()
    await remove(editor, '清单.csv')
    await remove(editor, '说明.pdf')
    failDeleteAsset = 52
    const save = editor.getByRole('button', { name: '保存', exact: true })
    await save.click()
    await editor.getByText('清单.csv', { exact: true }).waitFor({ state: 'hidden' })
    await save.click()
    await editor.waitFor({ state: 'hidden' })
    await issueAttachments.getByRole('link', { name: '评论上传.txt' }).waitFor()
    assert.equal(await issueAttachments.getByRole('link').count(), 1)
    const comment = page.locator('.timeline-entry.comment[data-event-id="95"]')
    await comment.getByRole('button', { name: '编辑评论' }).click()
    await remove(comment, '原生评论.zip')
    await comment.getByRole('button', { name: '撤销删除 原生评论.zip' }).click()
    await remove(comment, '评论上传.txt')
    await comment.getByRole('button', { name: '取消', exact: true }).click()
    await comment.getByRole('link', { name: '文件' }).waitFor()
    await comment.getByRole('button', { name: '编辑评论' }).click()
    await remove(comment, '原生评论.zip')
    await remove(comment, '评论上传.txt')
    await comment.getByRole('button', { name: '保存评论' }).click()
    await comment.getByRole('button', { name: '编辑评论' }).waitFor()
    assert.equal(comments[0].body.trim(), '请查收')
    assert.deepEqual(comments[0].assets, [])
    assert.equal([...imageFiles.values()].some(file => file.number === 1), false)
    await page.reload()
    await firstIssue.click()
    await comment.getByText('请查收', { exact: true }).waitFor()
    assert.equal(await issueAttachments.count(), 0)
    const composer = page.locator('.comment-editor')
    const report = { name: '账号信息.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from('PK-test') }
    const note = { name: '补充.txt', mimeType: 'text/plain', buffer: Buffer.from('note') }
    const commentCount = comments.length, fileCount = commentFiles.size
    await composer.locator('input[type=file]').setInputFiles([report, note])
    await composer.getByRole('link', { name: note.name }).waitFor()
    assert.equal(commentFiles.size, fileCount)
    assert.equal(await issueAttachments.count(), 0)
    failNextImage = note.name
    const publish = composer.getByRole('button', { name: '评论', exact: true })
    await publish.click()
    await page.getByText(/评论已创建，草稿已保留/).waitFor()
    assert.equal(comments.length, commentCount + 1)
    const owner = comments.at(-1)
    assert.deepEqual(owner.assets.map(asset => asset.name), [report.name])
    await publish.click()
    await composer.getByRole('link', { name: report.name }).waitFor({ state: 'detached' })
    const posted = page.locator(`.timeline-entry.comment[data-event-id="${owner.id}"]`)
    await posted.getByRole('link', { name: report.name }).waitFor()
    assert.equal(comments.length, commentCount + 1)
    assert.deepEqual(owner.assets.map(asset => asset.name), [report.name, note.name])
    assert.equal(commentFiles.size, fileCount + 2)
    assert.doesNotMatch(owner.body, /taskflow-image:/)
    const extra = { ...note, name: '编辑评论.txt' }
    await posted.getByRole('button', { name: '编辑评论' }).click()
    await posted.locator('input[type=file]').setInputFiles(extra)
    await posted.getByRole('link', { name: extra.name }).waitFor()
    await posted.getByRole('button', { name: '取消', exact: true }).click()
    assert.equal(commentFiles.size, fileCount + 2)
    await posted.getByRole('button', { name: '编辑评论' }).click()
    await posted.locator('input[type=file]').setInputFiles(extra)
    await posted.getByRole('link', { name: extra.name }).waitFor()
    await posted.getByRole('button', { name: '保存评论' }).click()
    await posted.getByRole('button', { name: '编辑评论' }).waitFor()
    await page.reload()
    await firstIssue.click()
    await posted.getByRole('link', { name: extra.name }).waitFor()
    await posted.getByRole('link', { name: report.name }).waitFor()
    assert.equal(await issueAttachments.count(), 0)
    assert.equal([...imageFiles.values()].some(file => file.number === 1), false)
    assert.deepEqual(errors, [])
    console.log('Attachment display, cancel, undo, partial failure, retry, comment link cleanup and persistence passed.')
    return
  }
  if (process.argv.includes('--closed-milestone')) {
    await firstIssue.waitFor()
    const archived = { ...issue, id: 4, number: 4, state: 'closed', title: '已关闭的历史工作', updated_at: '2020-01-01T00:00:00Z' }
    issues.push(archived, { ...archived, id: 5, number: 5, project_id: otherProject.id }, { ...archived, id: 6, number: 6, milestone: pastMilestone })
    const group = firstIssue.locator('xpath=ancestor::*[@role="treeitem"][2]').locator('.tree-node.milestone').first()
    const choice = page.getByRole('menuitemcheckbox', { name: '显示已关闭工作' })
    const closedRow = page.locator('.tree-node.issue[data-issue-number="4"]')
    const openMenu = async checked => {
      await group.click({ button: 'right' })
      assert.equal(await choice.getAttribute('aria-checked'), String(checked))
      assert.equal(await choice.evaluate(button => button === button.parentElement.lastElementChild), true)
    }
    await openMenu(false)
    await choice.click()
    await closedRow.waitFor()
    const titleStyle = row => row.locator('.tree-issue-title').evaluate(el => {
      const { fontStyle, textDecorationLine } = getComputedStyle(el)
      return { fontStyle, textDecorationLine }
    })
    assert.deepEqual(await titleStyle(closedRow), { fontStyle: 'normal', textDecorationLine: 'line-through' })
    assert.deepEqual(await titleStyle(firstIssue), { fontStyle: 'normal', textDecorationLine: 'none' })
    for (const selector of ['.tree-node-text', '.tree-node-text small']) {
      assert.equal(await closedRow.locator(selector).evaluate(el => getComputedStyle(el).textDecorationLine), 'none')
    }
    assert.equal(await page.locator('.tree-node.issue.closed').count(), 1)
    await page.reload()
    await closedRow.waitFor()
    await openMenu(true)
    await choice.click()
    await closedRow.waitFor({ state: 'hidden' })
    await page.reload()
    await openMenu(false)
    assert.equal(await page.locator('.tree-node.issue.closed').count(), 0)
    assert.deepEqual(errors, [])
    console.log('Milestone visibility passed: unchecked default, scoped history, persistence and removal.')
    return
  }
  if (process.argv.includes('--batch')) {
    await firstIssue.first().waitFor()
    await page.locator('.state-select').click()
    await page.getByRole('option', { name: '全部状态', exact: true }).click()
    const modeButton = page.getByRole('button', { name: '多选模式' })
    await modeButton.click()
    const row = (number, repository = 'team/web') => page.locator(`.tree-node.issue[data-issue-number="${number}"][data-repo="${repository}"]`)
    await row(1).getByRole('checkbox').check()
    await page.getByRole('button', { name: '批量操作1项', exact: true }).waitFor()
    await row(2).click()
    await page.getByRole('button', { name: '批量操作2项', exact: true }).waitFor()
    const untouched = structuredClone(issues[2])
    const otherRepoOriginal = structuredClone(secondIssue)
    const begin = async name => {
      await page.getByRole('button', { name: '批量操作' }).click()
      await page.getByRole('menuitem', { name, exact: true }).click()
      return page.getByRole('dialog', { name, exact: true })
    }
    const commit = async dialog => {
      await dialog.getByRole('button', { name: '确认应用' }).click()
      await dialog.waitFor({ state: 'hidden' })
    }
    for (const [name, state] of [['批量关闭', 'closed'], ['批量打开', 'open']]) {
      await commit(await begin(name))
      assert.deepEqual(issues.slice(0, 2).map(item => item.state), [state, state])
    }
    await commit(await begin('批量修改里程碑'))
    assert.ok(issues.slice(0, 2).every(item => item.milestone === null))
    const owners = await begin('批量修改负责人')
    await owners.locator('.el-select__wrapper').click()
    await page.getByRole('option', { name: /倪加奇/ }).click()
    await owners.getByRole('combobox').press('Escape')
    await commit(owners)
    assert.ok(issues.slice(0, 2).every(item => item.assignees.length === 1 && item.assignees[0].id === pinyinUser.id))
    const deadline = await begin('批量修改截止时间')
    const dateInput = deadline.getByPlaceholder('选择截止日期')
    await dateInput.fill('2026-12-20')
    await dateInput.press('Enter')
    await commit(deadline)
    assert.ok(issues.slice(0, 2).every(item => item.due_date.startsWith('2026-12-20')))
    const tagDialog = await begin('批量修改标签')
    await tagDialog.locator('.el-select__wrapper').click()
    await page.getByRole('option', { name: '已验证', exact: true }).click()
    await tagDialog.getByRole('combobox').press('Escape')
    failNextLabels = true
    await tagDialog.getByRole('button', { name: '确认应用' }).click()
    await tagDialog.getByText('已处理 1 项，1 项失败。').waitFor()
    await tagDialog.getByRole('button', { name: '完成' }).click()
    assert.deepEqual(otherIssue.labels.map(label => label.name), ['已验证'])
    assert.equal(await row(1).getByRole('checkbox').isChecked(), true)
    assert.equal(await row(2).getByRole('checkbox').isChecked(), false)
    const retry = await begin('批量修改标签')
    await commit(retry)
    assert.deepEqual(issue.labels, [])
    assert.deepEqual(issues[2], untouched)
    assert.deepEqual(secondIssue, otherRepoOriginal)
    await row(1, 'team/other').getByRole('checkbox').check()
    const byRepo = await begin('批量修改里程碑')
    await byRepo.locator('.el-form-item').filter({ hasText: 'team/web' }).locator('.el-select__wrapper').click()
    await page.getByRole('option', { name: milestone.title, exact: true }).click()
    await commit(byRepo)
    assert.equal(issue.milestone.id, milestone.id)
    assert.equal(secondIssue.milestone, null)
    await modeButton.click()
    assert.equal(await row(1).getByRole('checkbox').count(), 0)
    await row(1).click()
    await page.getByRole('heading', { name: issue.title, exact: true }).waitFor()
    assert.deepEqual(errors, [])
    console.log('Batch mode passed: all six actions, selection scope, partial failure and retry.')
    return
  }
  if (process.argv.includes('--issue-search')) await page.setViewportSize({ width: 1234, height: 955 })
  const searchBox = page.getByRole('textbox', { name: '搜索工作内容', exact: true })
  for (const query of ['现调功', 'PSH', 'exclog']) {
    await searchBox.fill('功调现')
    await page.waitForFunction(() => document.querySelectorAll('.tree-node.issue').length === 0)
    await searchBox.fill(query)
    await page.waitForFunction(() => {
      const rows = document.querySelectorAll('.tree-node.issue')
      return rows.length === 1 && rows[0].dataset.issueNumber === '2'
    })
  }
  const matchButton = page.getByRole('button', { name: '搜索匹配', exact: true })
  async function checkSearchButton(character) {
    assert.equal(await matchButton.innerText(), character)
    assert.equal(await matchButton.locator('svg').count(), 0)
  }
  await checkSearchButton('智')
  async function setSearchMode(label) {
    const inputRect = await searchBox.boundingBox(), buttonRect = await matchButton.boundingBox()
    const iconRect = await page.locator('.search-input .el-input__prefix .el-icon').boundingBox()
    assert.ok(iconRect.x + iconRect.width <= buttonRect.x && buttonRect.x + buttonRect.width <= inputRect.x)
    assert.ok(Math.abs(inputRect.y + inputRect.height / 2 - buttonRect.y - buttonRect.height / 2) < 2)
    await matchButton.click()
    const choice = page.getByRole('menuitem', { name: label, exact: true })
    await choice.hover()
    const description = await choice.getAttribute('aria-description')
    await page.waitForFunction(text => [...document.querySelectorAll('.el-popper.is-dark')].some(el =>
      el.textContent.trim() === text && el.getBoundingClientRect().width > 0 && getComputedStyle(el).opacity === '1'), description)
    const selected = page.locator('.search-match-menu [aria-current="true"]')
    const item = await selected.boundingBox(), text = await selected.locator('.search-mode-row > span').boundingBox()
    const check = await selected.locator('.search-mode-check').boundingBox()
    assert.ok(text.x - item.x <= 12 && check.x >= text.x + text.width)
    if (label === '连续包含') {
      await choice.waitFor()
      await screenshot('search-match-settings.png')
    }
    await choice.click()
    await checkSearchButton(label[0])
    assert.equal(await matchButton.getAttribute('title'), '搜索匹配：' + label)
  }
  const searchTarget = page.locator('.tree-node.issue[data-issue-number="2"]')
  await setSearchMode('连续包含')
  await searchTarget.waitFor({ state: 'hidden' })
  await searchBox.fill('exception_log')
  await searchTarget.waitFor()
  await setSearchMode('精确匹配')
  await searchTarget.waitFor({ state: 'hidden' })
  await searchBox.fill(issueBase + '2/?from=search#issuecomment-1')
  await searchTarget.waitFor()
  assert.equal(await page.locator('.tree-node.issue').count(), 1)
  await searchBox.fill(issueBase + '20')
  await searchTarget.waitFor({ state: 'hidden' })
  await searchBox.fill('GATEWAY_EXCEPTION_LOG.PNG')
  await searchTarget.waitFor()
  if (process.argv.includes('--issue-search')) {
    await page.reload()
    // The workspace restores its saved filters after the connection is ready.
    await searchTarget.waitFor()
    assert.equal(await matchButton.innerText(), '精')
    await searchBox.fill('gateway_exception_log.png')
    await searchTarget.waitFor()
    await searchBox.fill('exception_log')
    await searchTarget.waitFor({ state: 'hidden' })
    assert.deepEqual(errors, [])
    console.log(mode + ': all three search modes, unopened comments, filenames and persisted mode passed.')
    return
  }
  await setSearchMode('智能匹配')
  await searchBox.fill('')
  await firstIssue.click()
  await page.getByRole('heading', { name: '浏览器调试工作内容', exact: true }).waitFor()
  const linked = page.getByRole('link', { name: '关联工作', exact: true })
  await linked.hover()
  await page.locator('.issue-link-preview').getByText(`#2 ${otherIssue.title}`, { exact: true }).waitFor()
  await page.locator('.issue-link-preview').getByText('查看原始需求。', { exact: true }).waitFor()
  const verifyPreviewImage = async source => {
    const img = source.locator('.issue-link-preview img[alt="image.png"]')
    await img.waitFor()
    await source.waitForFunction(() => {
      const image = document.querySelector('.issue-link-preview img')
      return image?.complete && image.naturalWidth > 0
    })
    assert.equal(await img.getAttribute('src'), 'data:image/png;base64,' + previewBytes.toString('base64'))
  }
  await verifyPreviewImage(page)
  await screenshot('linked-issue-preview.png')
  await linked.click()
  await page.getByRole('heading', { name: otherIssue.title, exact: true }).waitFor()
  const backlink = page.locator('.comment').getByRole('link', { name: '返回需求', exact: true })
  await backlink.focus()
  await page.locator('.issue-link-preview').getByText(issue.title, { exact: false }).waitFor()
  await backlink.click()
  await page.getByRole('heading', { name: issue.title, exact: true }).waitFor()
  assert.equal(await page.getByRole('tab').count(), 3)
  await linked.hover()
  await verifyPreviewImage(page)
  await linked.click()
  assert.equal(await page.getByRole('tab').count(), 3)
  await page.reload()
  await page.getByRole('heading', { name: otherIssue.title, exact: true }).waitFor()
  assert.equal(await page.getByRole('tab').count(), 3)
  await page.getByRole('button', { name: /^关闭标签/ }).last().click()
  await page.getByRole('button', { name: /^关闭标签/ }).click()
  imageFiles.delete(previewUuid)
  otherIssue.body = '查看原始需求。'
  await page.getByRole('heading', { name: issue.title, exact: true }).waitFor()
  const detailActions = page.locator('.detail-link-actions')
  for (const theme of ['亮色', '暗色']) {
    await chooseTheme(theme)
    for (const name of ['固定到新标签页', '复制MCP信息', '复制链接地址', 'Gitea中打开']) {
      const button = detailActions.getByRole('button', { name, exact: true })
      const handle = await button.elementHandle()
      const checkColor = lightBackground => page.waitForFunction(({ el, background }) =>
        getComputedStyle(el).backgroundColor === background,
      { el: handle, background: theme === '暗色' ? 'rgb(43, 54, 70)' : lightBackground })
      await button.hover()
      await checkColor('rgb(245, 247, 250)')
      if (theme === '暗色' && name === '复制链接地址') {
        await screenshot('detail-actions-dark.png', page.locator('.detail-breadcrumb'))
      }
      await page.mouse.down()
      await checkColor('rgb(240, 242, 245)')
      await page.mouse.move(0, 0)
      await page.mouse.up()
    }
  }
  if (process.argv.includes('--issue-links')) {
    const pinPreview = detailActions.getByRole('button', { name: '固定到新标签页' })
    await pinPreview.click()
    await page.getByRole('tab', { selected: true }).locator('[aria-label=已固定]').waitFor()
    await page.getByRole('heading', { name: issue.title, exact: true }).waitFor()
    assert.equal(await pinPreview.count(), 0)
    await page.getByRole('tab', { name: '预览' }).click()
    await pinPreview.click()
    assert.equal(await page.getByRole('tab').count(), 2)
    assert.deepEqual(errors, [])
    console.log(`${mode}: linked issue previews, authenticated images and nested tabs and session restoration passed.`)
    return
  }
  await page.locator('.timeline-entry.change').nth(3).waitFor()
  assert.equal(await page.locator('.timeline-entry.change').count(), 4)
  await page.locator('.issue-timeline').getByText(/添加里程碑/).waitFor()
  await page.locator('.issue-timeline').getByText(/指派负责人「倪加奇」/).waitFor()
  await page.locator('.issue-timeline').getByText(/将工作内容添加到「Web 调试项目」项目/).waitFor()
  await screenshot('timeline-dark.png')
  await chooseTheme('亮色')
  await screenshot('timeline-light.png')
  await chooseTheme('暗色')
  failTimeline = true
  await firstIssue.click()
  await page.locator('.timeline-warning').waitFor()
  assert.equal(await page.locator('.timeline-entry.change').count(), 0)
  assert.equal(await page.locator('.comment-editor .ProseMirror').isEditable(), true)
  failTimeline = false
  await firstIssue.click()
  await page.locator('.timeline-entry.change').first().waitFor()
  assert.equal(await page.locator('.timeline-warning').count(), 0)
  assert.deepEqual(issueQueries, ['open', 'open'])
  await checkRefreshShortcut(page, () => issueQueries.length)
  const projectTitles = [project.title, otherProject.title, '未分配项目']
  assert.deepEqual(await page.locator('.tree-node.project .tree-node-text').allTextContents(), projectTitles)
  await page.locator('.tree-project-filter .el-select').click()
  await page.getByRole('option', { name: '未分配项目', exact: true }).waitFor()
  assert.deepEqual(await page.locator('.el-select-dropdown:visible .el-select-dropdown__item').allTextContents(), projectTitles)
  await page.keyboard.press('Escape')
  const labelTrigger = page.locator('.label-filter-trigger')
  const includeSelect = '.el-select:has(#label-filter-included)'
  const excludeSelect = '.el-select:has(#label-filter-excluded)'
  for (const [selector, query, name] of [
    ['.milestone-select', '1120', '2026-11-20'],
    [includeSelect, 'dys', '待验收'],
    [excludeSelect, 'dys', '待验收'],
    ['.tree-project-filter .el-select', 'webtsxm', 'Web 调试项目']
  ]) {
    const isLabel = selector === includeSelect || selector === excludeSelect
    if (selector === includeSelect) await labelTrigger.click()
    const picker = page.locator(selector)
    const options = isLabel ? picker : page
    await picker.click()
    await picker.locator('input').fill(query)
    await options.getByRole('option', { name, exact: true }).waitFor()
    await picker.locator('input').fill('nomatchzzzz')
    await options.getByRole('option', { name, exact: true }).waitFor({ state: 'hidden' })
    await picker.locator('input').fill(query.toUpperCase())
    await options.getByRole('option', { name, exact: true }).click()
    if (selector === '.milestone-select' || isLabel) {
      assert.equal(await picker.locator('input').inputValue(), '')
      await options.getByRole('option', { name, exact: true, selected: true }).waitFor()
    }
    await page.keyboard.press('Escape')
    await picker.hover(); await picker.locator('.el-select__clear').click()
    if (selector === excludeSelect) await labelTrigger.click()
  }
  await page.waitForFunction(() => document.querySelectorAll('.tree-node.issue').length === 3)
  const assigneeFilter = page.locator('.header-filters .assignee-select')
  await assigneeFilter.click()
  await assigneeFilter.locator('input').fill('tiaoshi')
  await page.getByRole('option', { name: user.full_name, exact: true }).waitFor()
  await assigneeFilter.locator('input').fill('TSYH')
  await page.getByRole('option', { name: user.full_name, exact: true }).click()
  assert.equal(await assigneeFilter.locator('input').inputValue(), '')
  await assigneeFilter.locator('input').fill('TSYH')
  await page.getByRole('option', { name: user.full_name, exact: true, selected: true }).waitFor()
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => document.querySelectorAll('.tree-node.issue').length === 2)
  await assigneeFilter.hover(); await assigneeFilter.locator('.el-select__clear').click()
  await page.waitForFunction(() => document.querySelectorAll('.tree-node.issue').length === 3)
  assert.equal(await page.locator('.label-row .gitea-label').first().evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(171, 205, 239)')
  assert.equal(await firstIssue.locator('.tree-label').first().evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(171, 205, 239)')
  const detailDeadline = page.locator('.metadata-grid > div').filter({ has: page.getByText('截止时间', { exact: true }) })
  await detailDeadline.getByText('2026-12-01', { exact: true }).waitFor()
  await firstIssue.getByText('2026-12-01 截止', { exact: true }).waitFor()
  const overdue = page.locator('.tree-node.issue[data-issue-number="2"] .tree-deadline')
  await overdue.filter({ hasText: '已逾期 1 天' }).waitFor()
  async function checkDeadlineBadge(locator, color) {
    const styles = await locator.evaluate(el => {
      const row = el.closest('.el-tree-node__content')
      const rowStyle = () => [getComputedStyle(row).backgroundColor, getComputedStyle(row).boxShadow]
      const badge = getComputedStyle(el.querySelector('span')).backgroundColor
      const before = rowStyle(), tone = el.dataset.tone
      delete el.dataset.tone
      const after = rowStyle()
      el.dataset.tone = tone
      return { badge, before, after }
    })
    assert.equal(styles.badge, color)
    assert.deepEqual(styles.before, styles.after)
  }
  await checkDeadlineBadge(overdue, 'rgb(255, 136, 149)')
  await page.locator('.tree-node.milestone.this-week').first().waitFor()
  await page.locator('.tree-node.milestone.overdue[title="2026-11-06"]').waitFor()
  assert.equal(await page.getByRole('button', { name: '连接设置', exact: true }).innerText(), '')
  assert.equal(await page.locator('.issue-byline').getByRole('button', { name: '编辑', exact: true }).count(), 0)
  await page.getByRole('button', { name: '编辑标题', exact: true }).waitFor()
  await page.getByRole('button', { name: '编辑工作说明', exact: true }).waitFor()
  const bodyHeading = page.locator('.section-label.editable-heading')
  const headingText = await bodyHeading.getByText('工作说明', { exact: true }).boundingBox()
  const editButton = await bodyHeading.getByRole('button').boundingBox()
  assert.ok(editButton.x >= headingText.x + headingText.width)
  assert.ok(Math.abs(headingText.y + headingText.height / 2 - editButton.y - editButton.height / 2) < 1)
  await screenshot('detail-edit-actions-dark.png')
  assert.match(await page.getByRole('button', { name: '关闭', exact: true }).getAttribute('class'), /el-button--danger/)
  assert.equal(await page.getByRole('button', { name: '关闭', exact: true }).locator('svg').count(), 1)
  assert.equal((await page.evaluate(() => window.taskflow.config())).data.repository, 'team/web')
  const milestoneFilter = page.locator('.header-filters .milestone-select')
  const initialQueryCount = issueQueries.length
  await milestoneFilter.click()
  await milestoneFilter.locator('input').fill('1120')
  await page.getByRole('option', { name: milestone.title, exact: true }).click()
  await page.keyboard.press('Escape')
  assert.equal(await page.locator('.tree-node.issue').count(), 2)
  assert.equal(await page.locator('.tree-node.project').count(), 2)
  assert.match(await page.locator('.tree-panel .panel-heading').innerText(), /2 项工作内容/)
  await milestoneFilter.hover(); await milestoneFilter.locator('.el-select__clear').click()
  await milestoneFilter.click()
  await page.getByRole('option', { name: '2026-11-06（已关闭）', exact: true }).click()
  await page.keyboard.press('Escape')
  assert.equal(await page.locator('.tree-node.issue').count(), 1)
  await milestoneFilter.hover(); await milestoneFilter.locator('.el-select__clear').click()
  await milestoneFilter.click()
  assert.equal(await page.getByRole('option', { name: '未分配里程碑', exact: true }).count(), 0)
  await page.keyboard.press('Escape')
  await firstIssue.waitFor()
  assert.equal(await page.locator('.tree-node.issue').count(), 3)
  assert.equal(issueQueries.length, initialQueryCount)
  const deniedSwitch = await page.evaluate(() => window.taskflow.selectRepository('team/other'))
  assert.equal(deniedSwitch.ok, false); assert.equal(deniedSwitch.error.code, 'REPO_LOCKED')
  await page.getByRole('button', { name: '连接设置', exact: true }).click()
  await dialog.locator('.el-select__wrapper.is-disabled').waitFor()
  await dialog.getByRole('button', { name: '完成', exact: true }).click()
  if (!desktop) {
    await page.evaluate(() => {
      window.copiedIssueLink = ''
      if (!navigator.clipboard) {
        window.addEventListener('copy', event => { window.copiedIssueLink = event.clipboardData.getData('text/plain') }, { once: true })
      } else {
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async text => { window.copiedIssueLink = text } } })
      }
    })
    await page.getByRole('button', { name: '复制链接地址', exact: true }).click()
    await page.getByText('Gitea 链接已复制', { exact: true }).waitFor()
    assert.equal(await page.evaluate(() => window.copiedIssueLink), issue.html_url)
    await page.evaluate(() => { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => { throw new Error('denied') } } }) })
    await page.getByRole('button', { name: '复制链接地址', exact: true }).click()
    await page.getByText('复制失败，请检查剪贴板权限后重试。', { exact: true }).waitFor()
  }
  issue.title = '跨仓库发布前的接口联调与异常场景验收结果复核'
  await firstIssue.click()
  await page.getByRole('heading', { name: issue.title, exact: true }).waitFor()
  const headingRow = page.locator('.detail-scroll .issue-heading')
  const editTitle = page.getByRole('button', { name: '编辑标题', exact: true })
  const inlineTitle = headingRow.getByRole('textbox', { name: '标题', exact: true })
  const headingLayout = () => headingRow.evaluate(row => ({
    height: row.getBoundingClientRect().height,
    bylineOffset: row.nextElementSibling.offsetTop - row.offsetTop
  }))
  const singleLine = await headingLayout()
  await headingRow.evaluate(row => { row.style.maxWidth = '320px' })
  const wrappedTitle = await headingLayout()
  assert.ok(wrappedTitle.height > singleLine.height)
  await editTitle.click()
  await inlineTitle.waitFor()
  assert.deepEqual(await headingLayout(), wrappedTitle)
  await headingRow.getByRole('button', { name: '取消', exact: true }).click()
  assert.deepEqual(await headingLayout(), wrappedTitle)
  await headingRow.evaluate(row => { row.style.removeProperty('max-width') })
  await editTitle.click()
  await inlineTitle.waitFor()
  assert.deepEqual(await headingLayout(), singleLine)
  await screenshot('inline-title-edit.png', headingRow)
  await inlineTitle.fill('页面内尚未保存的标题')
  assert.equal(await page.getByRole('dialog', { name: /编辑工作内容/ }).count(), 0)
  await page.locator('.tree-node.issue[data-issue-number="2"]').click()
  const leaveTitle = page.getByRole('dialog', { name: '未保存的修改', exact: true })
  await leaveTitle.locator('.el-message-box__headerbtn').click()
  assert.equal(await inlineTitle.inputValue(), '页面内尚未保存的标题')
  await page.locator('#issue-edit-title').getByRole('button', { name: '取消', exact: true }).click()
  await page.getByRole('heading', { name: issue.title, exact: true }).waitFor()
  await page.getByRole('button', { name: '编辑标题', exact: true }).click()
  const edit = page.getByRole('region', { name: /编辑工作内容/ })
  const checkEditorPinyin = async dialog => {
    const select = dialog.locator('.el-select').nth(2)
    const originalCount = await select.locator('.el-tag').count()
    await select.click()
    for (const query of ['njq', 'NIJIAQI', 'jia', '倪加']) {
      await select.locator('input').fill(query)
      await page.getByRole('option', { name: '倪加奇 (fixture-person)', exact: true }).waitFor()
      assert.equal(await page.getByRole('option', { name: 'Web 调试用户 (webtester)', exact: true }).count(), 0)
    }
    await page.getByRole('option', { name: '倪加奇 (fixture-person)', exact: true }).click()
    assert.equal(await select.locator('input').inputValue(), '')
    assert.equal(await select.locator('.el-tag').count(), originalCount + 1)
    await page.getByRole('option', { name: 'Web 调试用户 (webtester)', exact: true }).waitFor()
    await select.locator('input').press('Escape')
    await select.locator('.el-tag').filter({ hasText: '倪加奇' }).locator('.el-tag__close').click()
    assert.equal(await select.locator('.el-tag').count(), originalCount)
  }
  assert.equal(await edit.locator('label').count(), 0)
  assert.equal(await edit.getByRole('button', { name: '显示其他字段' }).count(), 0)
  await inlineTitle.fill('Web 模式编辑已验证')
  await edit.getByRole('button', { name: '保存' }).click()
  await page.getByRole('heading', { name: 'Web 模式编辑已验证', exact: true }).waitFor()
  await page.getByRole('button', { name: '编辑工作说明', exact: true }).click()
  const bodyModes = edit.locator('.issue-body-editor')
  async function checkExtraBodyLines(surface) {
    const extraLines = await surface.evaluate(element => {
      const style = getComputedStyle(element)
      const height = parseFloat(style.height)
      element.style.setProperty('--body-editor-extra-height', '0px')
      const originalHeight = parseFloat(style.height)
      element.style.removeProperty('--body-editor-extra-height')
      return (height - originalHeight) / parseFloat(style.lineHeight)
    })
    assert.ok(Math.abs(extraLines - 2) < 0.01, `工作说明编辑区增加了 ${extraLines} 行`)
  }
  await checkExtraBodyLines(bodyModes.locator('.ProseMirror'))
  await bodyModes.getByRole('button', { name: '源码', exact: true }).click()
  const bodySource = bodyModes.getByRole('textbox')
  await checkExtraBodyLines(bodySource)
  const updatedBody = await bodySource.inputValue() + '\n\n## 验收说明\n\n**保留格式**  '
  await bodySource.fill(updatedBody)
  await bodyModes.getByRole('button', { name: '预览', exact: true }).click()
  await bodyModes.getByRole('heading', { name: '验收说明' }).waitFor()
  await checkExtraBodyLines(bodyModes.locator('.md-preview'))
  await screenshot('markdown-body-preview.png')
  await bodyModes.getByRole('button', { name: '源码', exact: true }).click()
  assert.equal(await bodySource.inputValue(), updatedBody)
  await edit.getByRole('button', { name: '保存' }).click()
  await edit.waitFor({ state: 'hidden' })
  await page.getByRole('heading', { name: 'Web 模式编辑已验证', exact: true }).waitFor()
  assert.equal(issue.body, updatedBody)
  const composer = page.locator('.comment-editor')
  const commentField = composer.getByRole('textbox', { name: '评论', exact: true })
  const fitsFourLines = await commentField.evaluate(el => {
    const style = getComputedStyle(el)
    return el.clientHeight + 1 >= 4 * parseFloat(style.lineHeight) + parseFloat(style.paddingTop) + parseFloat(style.paddingBottom)
  })
  assert.ok(fitsFourLines, '空评论框应能容下四行正文')
  await commentField.fill('第一行')
  for (const line of ['第二行', '第三行', '第四行']) {
    await commentField.press('Enter')
    await page.keyboard.insertText(line)
  }
  assert.equal(await commentField.evaluate(el => el.scrollHeight <= el.clientHeight + 1), true)
  await screenshot('four-line-comment.png', composer)
  await composer.getByRole('button', { name: '源码', exact: true }).click()
  await composer.getByRole('textbox').fill('Web 模式评论已验证')
  await composer.getByRole('button', { name: '预览', exact: true }).click()
  await composer.getByRole('region', { name: '评论预览' }).getByText('Web 模式评论已验证').waitFor()
  await composer.getByRole('button', { name: '可视化编辑' }).click()
  assert.equal(await firstIssue.locator('.task-dot').evaluate(dot => getComputedStyle(dot).backgroundColor), 'rgb(54, 178, 130)')
  await page.waitForFunction(() => {
    const button = document.querySelector('.comment-editor button.el-button--primary:enabled')
    return button && getComputedStyle(button).backgroundColor === 'rgb(37, 99, 235)'
      && getComputedStyle(button.querySelector('span')).color === 'rgb(255, 255, 255)'
  })
  await page.getByRole('textbox', { name: '评论', exact: true }).press('ControlOrMeta+a')
  await page.keyboard.press('ControlOrMeta+b')
  await page.getByRole('button', { name: '评论', exact: true }).click()
  await page.locator('.comment strong').filter({ hasText: 'Web 模式评论已验证' }).waitFor()
  assert.equal(writes, 3)
  // Tree interactions use the local mock only; no production work is changed.
  await page.getByRole('button', { name: '一键折叠', exact: true }).click()
  await firstIssue.waitFor({ state: 'hidden' })
  await page.getByRole('button', { name: '刷新', exact: true }).click()
  await page.waitForFunction(() => document.querySelectorAll('.tree-panel .el-loading-mask').length === 0)
  await firstIssue.waitFor({ state: 'hidden' })
  await page.getByRole('button', { name: '一键展开', exact: true }).click()
  await firstIssue.waitFor()
  assert.match(await firstIssue.locator('.tree-assignees').innerText(), /Web 调试用户/)
  const divider = page.getByRole('separator', { name: '调整工作目录宽度', exact: true })
  const treeLabels = firstIssue.locator('.tree-label')
  const moreLabels = firstIssue.locator('.tree-label-more')
  const labelNames = issue.labels.map(label => label.name)
  assert.deepEqual(await treeLabels.allTextContents(), labelNames)
  assert.equal(await moreLabels.count(), 0)
  await divider.press('Home')
  await divider.press('Shift+ArrowRight')
  await moreLabels.filter({ hasText: /^\+[12]$/ }).waitFor()
  const shown = await treeLabels.count()
  assert.ok(shown > 0 && shown < labelNames.length)
  assert.deepEqual(await treeLabels.allTextContents(), labelNames.slice(0, shown))
  assert.equal(await moreLabels.innerText(), '+' + (labelNames.length - shown))
  assert.equal(await moreLabels.getAttribute('title'), labelNames.slice(shown).join('、'))
  assert.ok(await moreLabels.evaluate(el => el.getBoundingClientRect().right <= el.closest('.tree-issue-meta').getBoundingClientRect().right))
  await screenshot('tree-labels-narrow.png', firstIssue)
  await divider.press('Enter')
  await moreLabels.waitFor({ state: 'detached' })
  assert.deepEqual(await treeLabels.allTextContents(), labelNames)
  await screenshot('tree-labels-wide.png', firstIssue)
  const projectFilter = page.locator('.tree-project-filter .el-select')
  await projectFilter.click()
  await page.getByRole('option', { name: '未分配项目', exact: true }).click()
  await page.keyboard.press('Escape')
  await page.locator('.tree-node.issue[data-issue-number="3"]').waitFor()
  assert.equal(await page.locator('.tree-node.issue').count(), 1)
  assert.match(await page.locator('.tree-panel .panel-heading').innerText(), /1 项工作内容/)
  await projectFilter.hover(); await projectFilter.locator('.el-select__clear').click()
  await projectFilter.click()
  await page.getByRole('option', { name: otherProject.title, exact: true }).click()
  await page.keyboard.press('Escape')
  await page.locator('.tree-node.project[title="另一个项目"]').waitFor()
  await page.locator('.tree-node.issue[data-issue-number="2"]').waitFor()
  await page.locator('.tree-node.milestone').click({ button: 'right' })
  await page.getByRole('menuitem', { name: '新建工作内容', exact: true }).click()
  const create = page.getByRole('dialog', { name: '新建工作内容', exact: true })
  await create.getByRole('combobox', { name: '项目', exact: true }).click()
  await page.getByRole('option', { name: '未分配项目', exact: true }).waitFor()
  assert.deepEqual(await page.locator('.el-select-dropdown:visible .el-select-dropdown__item').allTextContents(), ['未分配项目', project.title, otherProject.title])
  await page.keyboard.press('Escape')
  assert.match(await create.locator('.el-select').nth(0).innerText(), /另一个项目/)
  const milestonePicker = create.locator('.el-select__wrapper').filter({ has: page.getByRole('combobox', { name: '里程碑', exact: true }) })
  const thisWeek = milestonePicker.getByRole('button', { name: '本周', exact: true })
  const nextWeek = milestonePicker.getByRole('button', { name: '下周', exact: true })
  assert.match(await milestonePicker.innerText(), /2026-11-20/)
  assert.equal(await nextWeek.isDisabled(), true)
  await thisWeek.click()
  await page.getByText('找不到对应的里程碑', { exact: true }).waitFor()
  assert.equal(await thisWeek.isEnabled(), true)
  assert.match(await milestonePicker.innerText(), /2026-11-20/)
  await milestonePicker.click()
  await page.getByRole('option', { name: '未分配里程碑', exact: true }).click()
  assert.match(await milestonePicker.innerText(), /未分配里程碑/)
  await nextWeek.click()
  assert.equal(await nextWeek.isDisabled(), true)
  assert.match(await milestonePicker.innerText(), /2026-11-20/)
  assert.equal(await milestonePicker.getByRole('combobox').getAttribute('aria-expanded'), 'false')
  const newDeadline = create.getByPlaceholder('选择截止日期')
  const thisFriday = create.getByRole('button', { name: '本周五', exact: true })
  const nextFriday = create.getByRole('button', { name: '下周五', exact: true })
  assert.equal(await newDeadline.inputValue(), '')
  await newDeadline.fill('2026-11-13')
  await newDeadline.press('Enter')
  assert.equal(await thisFriday.isDisabled(), true)
  await nextFriday.click()
  assert.equal(await thisFriday.isEnabled(), true)
  assert.equal(await nextFriday.isDisabled(), true)
  assert.equal(await newDeadline.inputValue(), '2026-11-20')
  await newDeadline.hover()
  await create.locator('.el-date-editor .clear-icon').click()
  assert.equal(await newDeadline.inputValue(), '')
  assert.equal(await nextFriday.isEnabled(), true)
  await thisFriday.click()
  assert.equal(await thisFriday.isDisabled(), true)
  assert.equal(await newDeadline.inputValue(), '2026-11-13')
  assert.match(await milestonePicker.innerText(), /2026-11-20/)
  for (const [name, query, option] of [
    ['项目', 'webtsxm', project.title],
    ['里程碑', '1120', milestone.title],
    ['标签管理', 'yyz', '已验证']
  ]) {
    const input = create.getByRole('combobox', { name, exact: true })
    await create.locator('.el-select').filter({ has: page.getByRole('combobox', { name, exact: true }) }).click()
    await input.fill(query)
    await page.getByRole('option', { name: option, exact: true }).waitFor()
    await input.fill('nomatchzzzz')
    await page.getByRole('option', { name: option, exact: true }).waitFor({ state: 'hidden' })
    await input.fill(query.toUpperCase())
    await page.getByRole('option', { name: option, exact: true }).waitFor()
    await create.getByPlaceholder('描述需要完成的工作').click()
  }
  await checkEditorPinyin(create)
  const picker = create.locator('.assignee-picker')
  const assignToMe = picker.locator('.el-select__wrapper').getByRole('button', { name: '指派给我', exact: true })
  await screenshot('create-assignees.png', create.locator('.issue-metadata-form'))
  await assignToMe.click()
  assert.equal(await picker.getByRole('combobox').getAttribute('aria-expanded'), 'false')
  assert.equal(await assignToMe.isDisabled(), true)
  await picker.locator('.el-tag').filter({ hasText: user.login }).locator('.el-tag__close').click()
  assert.equal(await assignToMe.isEnabled(), true)
  await picker.click()
  await page.getByRole('option', { name: '倪加奇 (fixture-person)', exact: true }).click()
  await picker.locator('input').press('Escape')
  await assignToMe.click()
  assert.equal(await picker.locator('.el-tag').count(), 2)
  await create.locator('.el-select').nth(3).click()
  await page.getByRole('option', { name: '已验证', exact: true }).click()
  await create.getByRole('combobox', { name: '标签管理', exact: true }).press('Escape')
  await create.locator('input').first().fill('从里程碑新建')
  await create.getByRole('button', { name: '保存' }).click()
  await page.getByRole('heading', { name: '从里程碑新建', exact: true }).waitFor()
  assert.equal(issues.at(-1).project_id, 2)
  assert.equal(issues.at(-1).milestone.id, 1)
  assert.deepEqual(issues.at(-1).assignees.map(person => person.login), [pinyinUser.login, user.login])
  assert.deepEqual(issues.at(-1).labels.map(label => label.id), [4])
  assert.equal(issues.at(-1).due_date, '2026-11-13T00:00:00Z')
  await detailDeadline.getByText('2026-11-13', { exact: true }).waitFor()
  const soon = page.locator(`.tree-node.issue[data-issue-number="${issues.at(-1).number}"] .tree-deadline`)
  await soon.filter({ hasText: '剩余 2 天' }).waitFor()
  await checkDeadlineBadge(soon, 'rgb(255, 192, 120)')
  await screenshot('issue-deadlines-dark.png')
  await projectFilter.hover()
  await projectFilter.locator('.el-select__clear').click()
  await firstIssue.click()
  await page.getByRole('heading', { name: 'Web 模式编辑已验证', exact: true }).waitFor()
  await page.locator('.comment-editor .ProseMirror').fill('保留的评论草稿')
  const otherLeaf = page.locator('.tree-node.issue[data-issue-number="2"]')
  await otherLeaf.click({ button: 'right' })
  await page.keyboard.press('Escape')
  assert.equal(await page.getByRole('menu', { name: '目录操作' }).count(), 0)
  await otherLeaf.click({ button: 'right' })
  await page.getByRole('menuitem', { name: '关闭工作内容', exact: true }).click()
  await otherLeaf.waitFor({ state: 'hidden' })
  assert.equal(otherIssue.state, 'closed')
  assert.equal(issue.state, 'open')
  assert.equal(await page.locator('.comment-editor .ProseMirror').textContent(), '保留的评论草稿')
  await page.getByRole('heading', { name: 'Web 模式编辑已验证', exact: true }).waitFor()
  await page.locator('.comment-editor .ProseMirror').press('ControlOrMeta+a')
  await page.keyboard.press('Backspace')
  // The detail action still targets the selected work, and supports reopening.
  await page.getByRole('button', { name: '关闭', exact: true }).click()
  await firstIssue.waitFor({ state: 'hidden' })
  await page.getByRole('button', { name: '重新打开', exact: true }).click()
  await firstIssue.waitFor()
  assert.equal(issue.state, 'open')
  assert.equal(writes, 7)
  // Editing only labels preserves the deadline.
  const metadataControls = page.locator('.metadata-grid')
  const editLabels = metadataControls.getByRole('button', { name: '编辑标签', exact: true })
  const editDate = metadataControls.getByRole('button', { name: '编辑截止时间', exact: true })
  const metadataActions = page.locator('.metadata-actions, .metadata-confirm')
  const finishMetadata = metadataActions.getByRole('button', { name: '完成', exact: true })
  const cancelMetadata = metadataActions.getByRole('button', { name: '取消', exact: true })
  const clearSelection = metadataActions.getByRole('button', { name: '清空', exact: true })
  const toggleLabel = name => page.getByRole('option', { name, exact: true }).click()
  // Re-selecting a label changes selection order only. Neither this nor cancellation should save.
  await editLabels.click()
  const beforeLabels = { writes, issueReads }
  await toggleLabel('待验收')
  await toggleLabel('待验收')
  await finishMetadata.click()
  await editLabels.click()
  await clearSelection.click()
  await page.keyboard.press('Escape')
  await editLabels.click()
  await toggleLabel('已验证')
  await cancelMetadata.click()
  await editLabels.click()
  await toggleLabel('待验收')
  await toggleLabel('接口')
  await toggleLabel('已验证')
  await screenshot('inline-labels.png', page.locator('.el-select-dropdown.metadata-picker:visible'))
  assert.deepEqual({ writes, issueReads }, beforeLabels)
  assert.deepEqual(issue.labels.map(label => label.id), [1, 2, 3])
  await finishMetadata.click()
  await editLabels.waitFor()
  assert.deepEqual(issue.labels.map(label => label.id), [3, 4])
  // One save uses one version-checked PATCH and one label replacement.
  assert.equal(writes, beforeLabels.writes + 2)
  await editLabels.click()
  await clearSelection.click()
  assert.equal(writes, beforeLabels.writes + 2)
  await metadataControls.locator('.label-row > label').click()
  await firstIssue.locator('.tree-no-label').waitFor()
  assert.equal(writes, beforeLabels.writes + 4)
  assert.deepEqual(issue.labels, [])
  assert.equal(issue.due_date, '2026-12-01T00:00:00Z')
  await editDate.click()
  const editDeadline = metadataControls.getByPlaceholder('选择截止日期')
  const beforeDate = { writes, issueReads }
  await page.locator('.metadata-picker:visible .el-date-table td.available').filter({ hasText: /^16$/ }).click()
  await page.locator('.el-popper.metadata-picker:visible').waitFor({ state: 'hidden' })
  assert.equal(await editDeadline.inputValue(), '2026-12-16')
  await screenshot('inline-deadline.png', metadataControls)
  await cancelMetadata.click()
  await editDate.click()
  await editDeadline.fill('2026-11-15')
  await editDeadline.press('Enter')
  assert.deepEqual({ writes, issueReads }, beforeDate)
  await finishMetadata.click()
  await firstIssue.getByText('剩余 4 天', { exact: true }).waitFor()
  assert.equal(writes, beforeDate.writes + 1)
  await editLabels.click()
  await page.getByRole('option', { name: '已验证', exact: true }).click()
  await finishMetadata.click()
  await firstIssue.locator('.tree-label').getByText('已验证', { exact: true }).waitFor()
  assert.equal(issue.due_date, '2026-11-15T00:00:00Z')
  await screenshot('issue-labels.png')
  await editDate.click()
  await editDeadline.hover()
  await metadataControls.locator('.el-date-editor .clear-icon').click()
  assert.equal(issue.due_date, '2026-11-15T00:00:00Z')
  await metadataControls.locator('.label-row > label').click()
  await detailDeadline.getByText('未设置', { exact: true }).waitFor()
  assert.equal(issue.due_date, null)
  assert.equal(await firstIssue.locator('.tree-deadline').count(), 0)
  await editLabels.click()
  failNextLabels = true
  const beforeFailure = writes
  await page.getByRole('option', { name: '待验收', exact: true }).click()
  await finishMetadata.click()
  await page.getByText('标签保存结果待确认，请核对最新值。').waitFor()
  assert.equal(writes, beforeFailure + 2)
  assert.deepEqual(issue.labels.map(label => label.id), [4])
  const labelFilter = page.locator(includeSelect)
  await labelTrigger.click()
  await labelFilter.click()
  assert.equal(await labelFilter.getByRole('option', { name: '已验证', exact: true }).locator('.gitea-label').evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(0, 170, 0)')
  await labelFilter.getByRole('option', { name: '已验证', exact: true }).click()
  assert.equal(await labelFilter.locator('.el-select__selected-item .gitea-label').evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(0, 170, 0)')
  await page.locator('.tree-node.issue[data-issue-number="3"]').waitFor({ state: 'hidden' })
  assert.equal(await page.locator('.tree-node.issue').count(), 2)
  assert.match(await page.locator('.tree-panel .panel-heading').innerText(), /2 项工作内容/)
  await labelFilter.hover(); await labelFilter.locator('.el-select__clear').click()
  await labelFilter.click()
  await labelFilter.getByRole('option', { name: '无标签', exact: true }).click()
  await page.keyboard.press('Escape')
  await firstIssue.waitFor({ state: 'hidden' })
  assert.equal(await page.locator('.tree-node.issue').count(), 1)
  await page.getByText('此工作内容不符合当前筛选条件，已从左侧目录隐藏。').waitFor()
  await page.mouse.move(10, 300)
  await page.waitForFunction(() => document.querySelectorAll('.el-message').length === 0)
  await labelFilter.hover()
  await labelFilter.locator('.el-select__clear').click()
  await labelTrigger.click()
  await firstIssue.waitFor()
  assert.equal(await page.locator('.tree-node.issue').count(), 3)
  const tabStorageKey = 'gitea-task-flow.detail-tabs.' + JSON.stringify([`http://127.0.0.1:${mock.address().port}`, user.id])
  const filterKey = repos => 'gitea-task-flow.filters.' + JSON.stringify([`http://127.0.0.1:${mock.address().port}`, user.id, repos.sort()])
  assert.deepEqual(await page.evaluate(() => ({ localKeys: Object.keys(localStorage).sort(), session: sessionStorage.length, node: typeof window.require })), { localKeys: [tabStorageKey, filterKey(['team/web']), 'gitea-task-flow.theme'], session: 0, node: 'undefined' })
  await page.setViewportSize({ width: 1219, height: 871 })
  await page.waitForFunction(() => Math.abs(document.querySelector('.tree-panel').getBoundingClientRect().width - Math.round(document.querySelector('.workspace-panels').clientWidth * 0.35)) < 2)
  await page.locator('.el-message').first().waitFor({ state: 'hidden' })
  const treeWidth = async () => (await page.locator('.tree-panel').boundingBox()).width
  const dragDivider = async delta => {
    const bounds = await divider.boundingBox()
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + 50)
    await page.mouse.down()
    await page.mouse.move(bounds.x + bounds.width / 2 + delta, bounds.y + 50, { steps: 8 })
    await page.mouse.up()
  }
  const originalWidth = await treeWidth()
  await page.locator('.comment-editor .ProseMirror').fill('调整宽度时保留的草稿')
  await dragDivider(96)
  await page.waitForFunction(width => Math.abs(document.querySelector('.tree-panel').getBoundingClientRect().width - width - 96) < 2, originalWidth)
  assert.equal(await page.locator('.comment-editor .ProseMirror').textContent(), '调整宽度时保留的草稿')
  await page.getByRole('heading', { name: 'Web 模式编辑已验证', exact: true }).waitFor()
  await dragDivider(-1000)
  assert.equal(await treeWidth(), 320)
  await dragDivider(1000)
  assert((await page.locator('.detail-panel').boundingBox()).width >= 420)
  const wideWidth = await treeWidth()
  await page.setViewportSize({ width: 1080, height: 700 })
  await page.waitForFunction(() => document.querySelector('.detail-panel').getBoundingClientRect().width >= 420)
  assert(await treeWidth() < wideWidth)
  assert.equal(await page.evaluate(() => document.body.scrollWidth <= innerWidth), true)
  await page.setViewportSize({ width: 1219, height: 871 })
  await page.waitForFunction(width => Math.abs(document.querySelector('.tree-panel').getBoundingClientRect().width - width) < 2, wideWidth)
  await divider.dblclick()
  assert(Math.abs(await treeWidth() - originalWidth) < 2)
  assert.equal(await page.evaluate(() => localStorage.getItem('gitea-task-flow.tree-width')), null)
  await divider.focus()
  await page.keyboard.press('ArrowRight')
  assert(Math.abs(await treeWidth() - originalWidth - 16) < 2)
  const beforeCancel = await treeWidth()
  const handle = await divider.boundingBox()
  await page.mouse.move(handle.x + 3, handle.y + 50); await page.mouse.down()
  await page.mouse.move(handle.x + 83, handle.y + 50, { steps: 4 })
  await page.keyboard.press('Escape'); await page.mouse.up()
  assert.equal(await treeWidth(), beforeCancel)
  assert.equal(await page.locator('body').evaluate(body => body.classList.contains('is-resizing-workspace')), false)
  await dragDivider(64)
  const savedTreeWidth = await treeWidth()
  assert.equal(Number(await page.evaluate(() => localStorage.getItem('gitea-task-flow.tree-width'))), savedTreeWidth)
  await page.locator('.comment-editor .ProseMirror').press('ControlOrMeta+a')
  await page.keyboard.press('Backspace')
  const pasteImage = async (target = page.locator('.comment-editor .ProseMirror')) => {
    const base64 = (await readFile(resolve('src/renderer/public/icon.png'))).toString('base64')
    await target.evaluate((textarea, base64) => {
      const data = new DataTransfer()
      data.items.add(new File([Uint8Array.from(atob(base64), c => c.charCodeAt(0))], 'clipboard.png', { type: 'image/png' }))
      textarea.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
    }, base64)
  }
  await page.locator('.comment-editor .ProseMirror').fill('前缀后缀')
  await page.locator('.comment-editor .ProseMirror').press('Home')
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowRight')
  const issueFileCount = imageFiles.size
  await pasteImage()
  await page.getByRole('textbox', { name: '评论', exact: true }).getByRole('img', { name: 'clipboard.png' }).waitFor()
  assert.equal(await page.locator('.comment-editor .ProseMirror').textContent(), '前缀clipboard.png后缀')
  assert.equal(imageFiles.size, issueFileCount)
  await page.getByRole('button', { name: '评论', exact: true }).click()
  await page.waitForFunction(() => { const image = document.querySelector('.comment img'); return image?.src.startsWith('data:image/png') && image.complete && image.naturalWidth > 0 })
  assert.equal(imageFiles.size, issueFileCount)
  await page.locator('.comment-editor .ProseMirror').fill('失败时保留此草稿')
  failNextImage = true
  const beforeFailedComment = comments.length
  await pasteImage()
  await page.locator('.comment-editor').getByRole('img', { name: 'clipboard.png' }).waitFor()
  await page.getByRole('button', { name: '评论', exact: true }).click()
  await page.getByText(/评论已创建，草稿已保留/).waitFor()
  assert.equal(comments.length, beforeFailedComment + 1)
  assert.match(await page.locator('.comment-editor .ProseMirror').textContent(), /clipboard\.png/)
  await page.getByRole('button', { name: '评论', exact: true }).click()
  await page.locator('.comment-editor').getByRole('img', { name: 'clipboard.png' }).waitFor({ state: 'detached' })
  assert.equal(comments.length, beforeFailedComment + 1)
  assert.equal(comments.at(-1).assets.length, 1)
  assert.equal(imageFiles.size, issueFileCount)
  // Images uploaded through Gitea's comment editor belong to the comment,
  // and deliberately do not appear in the issue's /assets response.
  const commentBytes = await readFile(resolve('src/renderer/public/icon.png'))
  const commentAssets = [1, 2].map(index => {
    const uuid = `abcdef12-1234-1234-1234-${String(index).padStart(12, '0')}`
    const attachment = { id: 9000 + index, uuid, name: `评论图片${index}.png`, size: commentBytes.length, browser_download_url: `http://127.0.0.1:${mock.address().port}/attachments/${uuid}` }
    commentFiles.set(uuid, { bytes: commentBytes, type: 'image/png' })
    return attachment
  })
  comments.push({ id: 9001, user: pinyinUser, body: `Gitea 评论附件验证\n![image.png](${commentAssets[0].browser_download_url})\n![image.png](attachments/${commentAssets[1].uuid})`, assets: commentAssets, created_at: new Date().toISOString(), updated_at: new Date().toISOString() })
  const uuid = 'abcdef12-1234-1234-1234-000000000003'
  const bytes = Buffer.from('mock service log')
  const logFile = { id: 9003, uuid, name: 'service.log', size: bytes.length, browser_download_url: `http://127.0.0.1:${mock.address().port}/attachments/${uuid}` }
  commentFiles.set(uuid, { bytes, type: 'application/octet-stream', downloadName: logFile.name })
  comments.push({ id: 9002, user, body: '已下载', assets: [logFile], created_at: issue.updated_at, updated_at: issue.updated_at })
  await firstIssue.click()
  await page.waitForFunction(() => {
    const images = [...document.querySelectorAll('.comment[data-event-id="9001"] img')]
    return images.length === 2 && images.every(img => img.src.startsWith('data:image/png') && img.complete && img.naturalWidth > 0)
  })
  await page.locator('.comment[data-event-id="9001"]').scrollIntoViewIfNeeded()
  await screenshot('comment-attachment-images.png')
  await verifyImagePreview(page.locator('.comment[data-event-id="9001"] img').last())
  const logComment = page.locator('.comment[data-event-id="9002"]')
  await logComment.getByText('已下载', { exact: true }).waitFor()
  const downloadLink = logComment.getByRole('link', { name: logFile.name, exact: true })
  assert.equal(await downloadLink.getAttribute('href'), logFile.browser_download_url)
  if (desktop) {
    const folder = await mkdtemp(resolve(output, 'attachment-'))
    const filePath = resolve(folder, 'renamed.log')
    await application.evaluate(({ dialog }, filePath) => {
      let calls = 0
      globalThis.firstAttachmentDialog = new Promise(resolve => {
        dialog.showSaveDialog = async (_sender, options) => {
          if (++calls === 1) {
            resolve(options.defaultPath)
            return { canceled: true, filePath: '' }
          }
          return { canceled: false, filePath }
        }
      })
    }, filePath)
    const [suggested] = await Promise.all([application.evaluate(() => globalThis.firstAttachmentDialog), downloadFromMenu(downloadLink)])
    assert.equal(suggested, logFile.name)
    await assert.rejects(readFile(filePath), { code: 'ENOENT' })
    await downloadFromMenu(downloadLink)
    await page.getByText('附件已保存', { exact: true }).waitFor()
    assert.deepEqual(await readFile(filePath), bytes)
    assert.equal(commentFiles.get(uuid).downloads, 1)
    commentFiles.delete(uuid)
    await downloadFromMenu(downloadLink)
    await page.getByText('目标不存在或当前账号无权访问。', { exact: true }).waitFor()
    assert.deepEqual(await readFile(filePath), bytes)
  } else {
    await verifyWebAttachmentSave(downloadLink, logFile.name, bytes)
  }
  // Repository label definitions are managed from the project configuration dialog.
  await page.getByRole('button', { name: '项目配置', exact: true }).click()
  const manager = page.getByRole('dialog', { name: '项目配置' })
  await manager.locator('.el-radio-button__inner').getByText('标签', { exact: true }).click()
  await manager.getByRole('button', { name: '新建标签', exact: true }).click()
  await manager.getByRole('textbox', { name: '配置名称' }).fill('待发布')
  await manager.getByRole('textbox', { name: '标签颜色' }).fill('#67c23a')
  await manager.getByRole('textbox', { name: '配置描述' }).fill('准备发布的工作内容')
  await manager.locator('.el-radio-button__inner').getByText('项目', { exact: true }).click()
  const dirtyPrompt = page.getByRole('dialog', { name: '未保存的修改' })
  await dirtyPrompt.waitFor()
  await dirtyPrompt.locator('.el-message-box__headerbtn').click()
  assert.equal(await manager.getByRole('textbox', { name: '配置名称' }).inputValue(), '待发布')
  await manager.getByRole('button', { name: '保存', exact: true }).click()
  const createdLabelRow = manager.getByRole('row').filter({ hasText: '待发布' })
  await createdLabelRow.waitFor()
  assert.equal(labels.at(-1).color, '#67c23a')
  assert.equal(labels.at(-1).description, '准备发布的工作内容')
  await createdLabelRow.getByRole('button', { name: '归档', exact: true }).click()
  await createdLabelRow.getByText('已归档', { exact: true }).waitFor()
  await manager.locator('.el-dialog__headerbtn').click()
  await manager.waitFor({ state: 'hidden' })
  await editLabels.click()
  assert.equal(await page.getByRole('option', { name: '待发布（已归档）', exact: true }).getAttribute('aria-disabled'), 'true')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: '项目配置', exact: true }).click()
  await createdLabelRow.getByRole('button', { name: '恢复', exact: true }).click()
  await createdLabelRow.getByText('可使用', { exact: true }).waitFor()
  await manager.getByRole('row').filter({ hasText: '已验证' }).getByRole('button', { name: '编辑', exact: true }).click()
  await manager.getByRole('textbox', { name: '配置名称' }).fill('已验收')
  await manager.getByRole('textbox', { name: '标签颜色' }).fill('#e6a23c')
  await manager.getByRole('button', { name: '保存', exact: true }).click()
  await manager.getByRole('row').filter({ hasText: '已验收' }).waitFor()
  await page.locator('.el-message').last().waitFor({ state: 'hidden' })
  await screenshot('label-manager-dark.png')
  await manager.locator('.el-dialog__headerbtn').click()
  await manager.waitFor({ state: 'hidden' })
  await firstIssue.locator('.tree-label').getByText('已验收', { exact: true }).waitFor()
  await page.locator('.detail-panel').getByText('已验收', { exact: true }).waitFor()
  await labelTrigger.click()
  await labelFilter.click()
  await labelFilter.getByRole('option', { name: '已验收', exact: true }).click()
  assert.equal(await page.locator('.tree-node.issue').count(), 2)
  await page.mouse.move(10, 300)
  await page.waitForFunction(() => document.querySelectorAll('.el-message').length === 0)
  await labelFilter.hover(); await labelFilter.locator('.el-select__clear').click()
  await labelTrigger.click()
  // New issue image drafts must survive a failed upload without creating twice.
  await page.getByRole('button', { name: '新建工作内容', exact: true }).click()
  const imageEditor = page.getByRole('dialog', { name: '新建工作内容', exact: true })
  await imageEditor.locator('input').first().fill('正文图片测试')
  const bodyEditor = imageEditor.locator('.issue-body-editor .ProseMirror')
  const previousViewport = page.viewportSize()
  await bodyEditor.fill(Array.from({ length: 80 }, (_, index) => `工作说明第 ${index + 1} 行`).join('\n'))
  for (const viewport of [{ width: 1262, height: 955 }, { width: 1080, height: 700 }]) {
    await page.setViewportSize(viewport)
    const layout = await bodyEditor.evaluate(editor => {
      const overlay = editor.closest('.el-overlay-dialog')
      const body = editor.closest('.el-dialog__body')
      const fields = Array.from(body.querySelectorAll('.issue-metadata-form > .el-form-item'))
      const save = overlay.querySelector('.issue-save-button').getBoundingClientRect()
      editor.scrollTop = editor.scrollHeight
      return {
        rows: fields.map(item => Math.round(item.getBoundingClientRect().top)),
        editorHeight: editor.clientHeight,
        editorScrolled: editor.scrollTop > 0,
        formOverflow: body.scrollHeight - body.clientHeight,
        overlayOverflow: overlay.scrollHeight - overlay.clientHeight,
        pageOverflow: document.documentElement.scrollHeight - document.documentElement.clientHeight,
        saveVisible: save.top >= 0 && save.bottom <= innerHeight
      }
    })
    const [projectY, milestoneY, assigneeY, labelY, deadlineY] = layout.rows
    assert.ok(projectY === milestoneY && assigneeY === labelY && projectY < assigneeY && assigneeY < deadlineY)
    if (viewport.height === 955) assert.ok(layout.editorHeight >= 300, JSON.stringify(layout))
    assert.ok(layout.editorScrolled && layout.saveVisible, JSON.stringify(layout))
    assert.ok(Math.max(layout.formOverflow, layout.overlayOverflow, layout.pageOverflow) <= 1, JSON.stringify(layout))
  }
  if (previousViewport) await page.setViewportSize(previousViewport)
  await bodyEditor.click()
  await bodyEditor.fill('前缀后缀')
  await bodyEditor.press('Home')
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowRight')
  assert.equal(await bodyEditor.evaluate(el => el.ownerDocument.getSelection().anchorOffset), 2)
  const beforeDraftWrites = writes, beforeDraftIssues = issues.length, beforeDraftImages = imageFiles.size
  await pasteImage(bodyEditor)
  await imageEditor.getByText('1 个附件待上传，保存时上传到 Gitea', { exact: true }).waitFor()
  assert.equal(writes, beforeDraftWrites)
  assert.equal(await bodyEditor.textContent(), '前缀clipboard.png后缀')
  failNextImage = true
  await imageEditor.getByRole('button', { name: '保存', exact: true }).click()
  await page.getByText('没有执行此操作的权限，或登录已失效。', { exact: true }).waitFor()
  assert.equal(issues.length, beforeDraftIssues + 1)
  const bodyIssue = issues.at(-1)
  assert.doesNotMatch(bodyIssue.body, /taskflow-image:|base64/)
  assert.doesNotMatch(bodyIssue.body, /clipboard\.png/)
  await bodyEditor.getByRole('img', { name: 'clipboard.png' }).waitFor()
  await imageEditor.getByRole('button', { name: '保存', exact: true }).click()
  await imageEditor.waitFor({ state: 'hidden' })
  assert.equal(issues.length, beforeDraftIssues + 1)
  assert.equal(imageFiles.size, beforeDraftImages + 1)
  assert.match(bodyIssue.body, /^前缀\s*!\[clipboard\.png\]\([^)]*attachments[^)]*\)\s*后缀$/)
  await page.waitForFunction(number => {
    const row = document.querySelector(`.tree-node.issue[data-issue-number="${number}"]`)
    const item = row?.closest('[role="treeitem"]')
    const viewport = document.querySelector('.tree-scroll')?.getBoundingClientRect()
    const rect = row?.getBoundingClientRect()
    return item?.classList.contains('is-current') && rect && viewport && rect.height > 0 && rect.top >= viewport.top && rect.bottom <= viewport.bottom
  }, bodyIssue.number)
  await page.waitForFunction(() => { const img = document.querySelector('.detail-scroll > .markdown img'); return img?.src.startsWith('data:image/png') && img.complete && img.naturalWidth > 0 })
  await verifyImagePreview(page.locator('.detail-scroll > .markdown img').first())
  await page.getByRole('button', { name: '编辑工作说明', exact: true }).click()
  const existingImageEditor = page.getByRole('region', { name: `编辑工作内容 #${bodyIssue.number}` })
  assert.equal(await existingImageEditor.evaluate(el => !!el.closest('.detail-scroll #issue-edit-body')), true)
  assert.equal(await page.getByRole('dialog', { name: /编辑工作内容/ }).count(), 0)
  assert.equal(await existingImageEditor.getByPlaceholder('描述需要完成的工作').count(), 0)
  await page.waitForFunction(() => document.activeElement?.matches('.issue-body-editor .ProseMirror'))
  await pasteImage(existingImageEditor.locator('.issue-body-editor .ProseMirror'))
  await existingImageEditor.getByText('1 个附件待上传，保存时上传到 Gitea', { exact: true }).waitFor()
  await existingImageEditor.getByRole('button', { name: '保存', exact: true }).click()
  await existingImageEditor.waitFor({ state: 'hidden' })
  assert.equal(issues.length, beforeDraftIssues + 1)
  assert.equal(imageFiles.size, beforeDraftImages + 2)
  assert.equal((bodyIssue.body.match(/\/attachments\//g) || []).length, 2)
  // Closed milestones remain in historical groups, but are not selectable.
  await page.locator('.tree-node.issue[data-issue-number="3"]').click()
  await metadataControls.getByRole('button', { name: '编辑里程碑', exact: true }).click()
  assert.match(await metadataControls.locator('.el-select').innerText(), /2026-11-06/)
  await page.getByRole('option', { name: milestone.title, exact: true }).waitFor()
  assert.equal(await page.getByRole('option').filter({ hasText: '2026-11-06' }).count(), 0)
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: '编辑标题', exact: true }).click()
  const closedMilestoneEditor = page.getByRole('region', { name: '编辑工作内容 #3', exact: true })
  await closedMilestoneEditor.locator('input').first().fill('已关闭里程碑关联保留')
  await closedMilestoneEditor.getByRole('button', { name: '保存', exact: true }).click()
  await closedMilestoneEditor.waitFor({ state: 'hidden' })
  assert.equal(issues.find(item => item.number === 3).milestone.id, 2)
  await page.locator('.tree-node.milestone[title="2026-11-06"]').click({ button: 'right' })
  await page.getByRole('menuitem', { name: '新建工作内容', exact: true }).click()
  const fromClosedMilestone = page.getByRole('dialog', { name: '新建工作内容', exact: true })
  assert.match(await fromClosedMilestone.locator('.el-select').nth(1).innerText(), /未分配里程碑/)
  await fromClosedMilestone.locator('.el-select').nth(1).click()
  await page.getByRole('option', { name: milestone.title, exact: true }).waitFor()
  assert.equal(await page.getByRole('option').filter({ hasText: '2026-11-06' }).count(), 0)
  await fromClosedMilestone.getByRole('button', { name: '取消', exact: true }).click()
  await fromClosedMilestone.waitFor({ state: 'hidden' })
  // Calendar-based milestone creation: Friday title, Sunday deadline, empty description.
  await page.getByRole('button', { name: '项目配置', exact: true }).click()
  await manager.locator('.el-radio-button__inner').getByText('里程碑', { exact: true }).click()
  await manager.getByRole('button', { name: '新建里程碑', exact: true }).click()
  const calendar = page.locator('.el-picker-panel:visible')
  await calendar.waitFor()
  assert.equal(await manager.getByRole('button', { name: '保存', exact: true }).isDisabled(), true)
  assert.equal(await manager.getByRole('textbox', { name: '配置描述' }).count(), 0)
  const thursday = calendar.locator('td').filter({ hasText: /^12$/ })
  assert.match(await thursday.getAttribute('class'), /disabled/)
  await thursday.click()
  assert.equal(await manager.getByRole('button', { name: '保存', exact: true }).isDisabled(), true)
  const friday = calendar.locator('td').filter({ hasText: /^13$/ })
  assert.doesNotMatch(await friday.getAttribute('class'), /disabled/)
  await friday.click()
  await manager.locator('.milestone-preview').getByText('2026-11-13', { exact: true }).waitFor()
  await manager.locator('.milestone-preview').getByText('2026-11-15', { exact: true }).waitFor()
  await screenshot('friday-milestone.png')
  await manager.getByRole('button', { name: '保存', exact: true }).click()
  await manager.getByRole('row').filter({ has: page.getByRole('cell', { name: '2026-11-13', exact: true }) }).filter({ hasText: '2026-11-15' }).waitFor()
  assert.deepEqual(milestones.at(-1), { id: 3, title: '2026-11-13', description: '', due_on: '2026-11-15T00:00:00Z', state: 'open' })
  await manager.getByRole('row').filter({ hasText: '2026-11-15' }).getByRole('button', { name: '编辑', exact: true }).click()
  await manager.getByRole('textbox', { name: '配置名称' }).waitFor()
  assert.equal(await manager.getByRole('textbox', { name: '配置名称' }).inputValue(), '2026-11-13')
  await manager.getByRole('button', { name: '返回列表', exact: true }).click()
  await manager.locator('.el-dialog__headerbtn').click()
  await manager.waitFor({ state: 'hidden' })
  await firstIssue.click()
  // State switches fetch only that state and preserve the selected detail/comment draft.
  const stateFilter = page.locator('.state-select')
  await page.locator('.comment-editor .ProseMirror').fill('切换状态保留的评论')
  await stateFilter.click(); await page.getByRole('option', { name: '已关闭', exact: true }).click()
  await page.locator('.tree-node.issue[data-issue-number="2"]').waitFor()
  assert.equal(issueQueries.at(-1), 'closed')
  assert.equal(await page.locator('.tree-node.issue').count(), issues.filter(item => item.state === 'closed').length)
  assert.equal(await page.locator('.comment-editor .ProseMirror').textContent(), '切换状态保留的评论')
  await stateFilter.click(); await page.getByRole('option', { name: '全部状态', exact: true }).click()
  await firstIssue.waitFor()
  await page.waitForFunction(() => document.querySelectorAll('.tree-panel .el-loading-mask').length === 0)
  assert.equal(issueQueries.at(-1), 'all')
  assert.equal(await page.locator('.tree-node.issue').count(), issues.length)
  const rangePicker = page.locator('.issue-date-range')
  assert.equal(await rangePicker.count(), 1)
  assert.deepEqual(await rangePicker.locator('input').evaluateAll(inputs => inputs.map(input => input.value)), ['2026-10-11', '2026-11-11'])
  assert.ok(issueRangeQueries.at(-1).since && issueRangeQueries.at(-1).before)
  const historicalMilestone = { ...milestone, id: 999, title: '历史范围里程碑' }
  const historical = { ...issue, id: 999, number: 999, state: 'closed', title: '历史范围验证', milestone: historicalMilestone, updated_at: '2026-06-01T00:00:00Z' }
  milestones.push(historicalMilestone)
  issues.push(historical)
  await page.locator('.comment-editor .ProseMirror').press('ControlOrMeta+a')
  await page.keyboard.press('Backspace')
  await page.getByRole('button', { name: '刷新', exact: true }).click()
  await page.waitForFunction(() => document.querySelectorAll('.tree-panel .el-loading-mask').length === 0)
  assert.equal(await page.locator('.tree-node.issue[data-issue-number="999"]').count(), 0)
  await milestoneFilter.click()
  assert.equal(await page.getByRole('option', { name: historicalMilestone.title, exact: true }).count(), 0)
  await page.keyboard.press('Escape')
  await rangePicker.locator('input').first().click()
  for (const text of ['最近1个月', '最近2个月', '最近3个月', '最近6个月', '最近1年']) await page.getByRole('button', { name: text, exact: true }).waitFor()
  await page.getByRole('button', { name: '最近6个月', exact: true }).click()
  await page.locator('.tree-node.issue[data-issue-number="999"]').waitFor()
  assert.equal(await rangePicker.locator('input').first().inputValue(), '2026-05-11')
  assert.equal(new Date(issueRangeQueries.at(-1).since).getMonth(), 4)
  assert.equal(await page.evaluate(() => !!(document.querySelector('[data-filter=milestone]').compareDocumentPosition(document.querySelector('[data-filter=label]')) & Node.DOCUMENT_POSITION_FOLLOWING)), true)
  assert.equal(await page.getByRole('button', { name: '刷新', exact: true }).innerText(), '')
  assert.equal(await page.locator('.connected-user>span').textContent(), user.full_name)
  await screenshot('header-date-range-dark.png')
  await chooseTheme('亮色'); await expectTheme('light')
  await page.setViewportSize({ width: 1651, height: 871 })
  assert.equal(await page.evaluate(() => document.querySelector('.header-right').getBoundingClientRect().right <= window.innerWidth), true)
  await screenshot('header-date-range-light.png')
  await chooseTheme('暗色'); await expectTheme('dark')
  await page.setViewportSize({ width: 1460, height: 950 })
  await rangePicker.locator('input').first().fill('2026-05-01')
  await rangePicker.locator('input').last().fill('2026-07-01')
  await rangePicker.locator('input').last().press('Enter')
  await page.locator('.tree-node.issue[data-issue-number="1"]').waitFor({ state: 'hidden' })
  await page.waitForFunction(() => document.querySelectorAll('.tree-panel .el-loading-mask').length === 0)
  assert.equal(await page.locator('.tree-node.issue').count(), 1)
  assert.equal(new Date(issueRangeQueries.at(-1).before).getMonth(), 6)
  await milestoneFilter.click()
  const historicalOption = page.getByRole('option', { name: historicalMilestone.title, exact: true })
  await historicalOption.waitFor()
  assert.deepEqual(await page.locator('.el-select-dropdown:visible [role=option]:visible').allTextContents(), [historicalMilestone.title])
  await historicalOption.click()
  await page.keyboard.press('Escape')
  await rangePicker.locator('input').first().click(); await page.getByRole('button', { name: '最近1个月', exact: true }).click()
  await page.locator('.tree-node.issue[data-issue-number="999"]').waitFor({ state: 'hidden' })
  await milestoneFilter.locator('.el-tag').waitFor({ state: 'hidden' })
  await firstIssue.waitFor()
  issues.splice(issues.indexOf(historical), 1)
  milestones.splice(milestones.indexOf(historicalMilestone), 1)
  await stateFilter.click(); await page.getByRole('option', { name: '未关闭', exact: true }).click()
  await page.locator('.tree-node.issue[data-issue-number="2"]').waitFor({ state: 'hidden' })
  await page.waitForFunction(() => document.querySelectorAll('.tree-panel .el-loading-mask').length === 0)
  assert.equal(issueQueries.at(-1), 'open')
  assert.equal(await page.locator('.issue-date-range').count(), 0)
  assert.deepEqual(issueRangeQueries.at(-1), { since: null, before: null })
  assert.equal(await page.locator('.tree-node.issue').count(), issues.filter(item => item.state === 'open').length)
  await page.locator('.comment-editor .ProseMirror').press('ControlOrMeta+a')
  await page.keyboard.press('Backspace')
  await page.locator('.el-message').last().waitFor({ state: 'hidden' })
  await screenshot('web-workspace-dark.png')
  await chooseTheme('亮色'); await expectTheme('light')
  await page.emulateMedia({ colorScheme: 'dark' }); await expectTheme('light')
  await screenshot('web-workspace.png')
  await chooseTheme('跟随系统'); await expectTheme('dark')
  await page.emulateMedia({ colorScheme: 'light' }); await expectTheme('light')
  await chooseTheme('暗色'); await expectTheme('dark')
  await page.setViewportSize({ width: 1080, height: 700 })
  assert.equal(await page.evaluate(() => document.body.scrollWidth <= window.innerWidth), true)
  await page.reload(); await firstIssue.waitFor(); await expectTheme('dark')
  assert.equal(await treeWidth(), savedTreeWidth)
  assert.equal(await page.evaluate(() => localStorage.getItem('gitea-task-flow.theme')), 'dark')
  // General files: picker, drop and clipboard; only mock attachments are written.
  const transferFile = async (target, kind, name, type, contents) => {
    await target.evaluate((textarea, input) => {
      const data = new DataTransfer()
      data.items.add(new File([input.contents], input.name, { type: input.type }))
      textarea.dispatchEvent(input.kind === 'paste'
        ? new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true })
        : new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }))
    }, { kind, name, type, contents })
  }
  const largeFile = Buffer.alloc(13 * 1024 * 1024, 65)
  const fileCount = imageFiles.size
  await page.getByRole('button', { name: '新建工作内容', exact: true }).click()
  const fileEditor = page.getByRole('dialog', { name: '新建工作内容', exact: true })
  await fileEditor.locator('input').first().fill('普通附件测试')
  await fileEditor.locator('input[type=file]').setInputFiles([
    { name: '需求.pdf', mimeType: 'application/pdf', buffer: largeFile },
    { name: '报告.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer: Buffer.from('PK-docx') }
  ])
  await fileEditor.getByText('2 个附件待上传，保存时上传到 Gitea', { exact: true }).waitFor()
  await transferFile(fileEditor.getByRole('textbox', { name: '工作说明', exact: true }), 'drop', '资料.zip', 'application/zip', 'PK-zip')
  await fileEditor.getByText('3 个附件待上传，保存时上传到 Gitea', { exact: true }).waitFor()
  assert.equal(imageFiles.size, fileCount)
  await fileEditor.getByRole('button', { name: '保存', exact: true }).click()
  await fileEditor.waitFor({ state: 'hidden' })
  const fileIssue = issues.at(-1)
  assert.equal(imageFiles.size, fileCount + 3)
  assert.equal((fileIssue.body.match(/\/attachments\//g) || []).length, 3)
  assert.equal(fileIssue.body.includes('!['), false)
  assert.equal(fileIssue.body.includes('taskflow-image:'), false)
  await page.locator('.detail-scroll > .markdown').getByRole('link', { name: '需求.pdf', exact: true }).waitFor()
  assert.ok([...imageFiles.values()].find(file => file.attachment.name === '需求.pdf').bytes.equals(largeFile))
  assert.equal([...imageFiles.values()].find(file => file.attachment.name === '报告.docx').bytes.toString(), 'PK-docx')
  await page.getByRole('button', { name: '编辑工作说明', exact: true }).click()
  const fileEdit = page.getByRole('region', { name: `编辑工作内容 #${fileIssue.number}`, exact: true })
  await fileEdit.getByRole('button', { name: '源码', exact: true }).click()
  await transferFile(fileEdit.getByRole('textbox', { name: '工作说明 Markdown 源码', exact: true }), 'paste', '补充.txt', 'text/plain', '补充资料')
  await fileEdit.getByText('1 个附件待上传，保存时上传到 Gitea', { exact: true }).waitFor()
  await fileEdit.getByRole('button', { name: '保存', exact: true }).click()
  await fileEdit.waitFor({ state: 'hidden' })
  assert.equal(imageFiles.size, fileCount + 4)
  const commentEditor = page.locator('.comment-editor')
  await commentEditor.locator('input[type=file]').setInputFiles({ name: '评论.csv', mimeType: 'text/csv', buffer: largeFile })
  await commentEditor.getByRole('link', { name: '评论.csv', exact: true }).waitFor()
  await transferFile(commentEditor.locator('.ProseMirror'), 'paste', '评论.pdf', 'application/pdf', '%PDF-comment')
  await commentEditor.getByRole('link', { name: '评论.pdf', exact: true }).waitFor()
  await transferFile(commentEditor.locator('.ProseMirror'), 'drop', '评论.zip', 'application/zip', 'PK-comment')
  await commentEditor.getByRole('link', { name: '评论.zip', exact: true }).waitFor()
  assert.equal(imageFiles.size, fileCount + 4)
  assert.equal(await page.getByRole('list', { name: '正文附件' }).getByRole('link', { name: '评论.csv' }).count(), 0)
  assert.equal(await commentEditor.getByRole('textbox').getByRole('img').count(), 0)
  await commentEditor.getByRole('button', { name: '评论', exact: true }).click()
  await page.locator('.comment').getByRole('link', { name: '评论.zip', exact: true }).waitFor()
  assert.ok([...commentFiles.values()].find(file => file.attachment?.name === '评论.csv').bytes.equals(largeFile))
  assert.equal(imageFiles.size, fileCount + 4)
  await screenshot('general-attachments.png')
  const posted = page.locator('.timeline-entry.comment').filter({ hasText: '评论.zip' })
  const postedId = Number(await posted.getAttribute('data-event-id'))
  const updated = page.locator(`.timeline-entry.comment[data-event-id="${postedId}"]`)
  const inlineComment = updated.getByRole('region', { name: '编辑评论', exact: true })
  const editedBody = inlineComment.getByRole('textbox', { name: '评论内容' })
  const originalBody = comments.find(comment => comment.id === postedId).body
  await commentEditor.getByRole('textbox').fill('另一个待发表的评论')
  await posted.getByRole('button', { name: '编辑评论' }).click()
  assert.equal(await page.getByRole('dialog', { name: '编辑评论' }).count(), 0)
  await editedBody.fill('取消本次修改')
  await inlineComment.getByRole('button', { name: '取消', exact: true }).click()
  assert.equal(comments.find(comment => comment.id === postedId).body, originalBody)
  await updated.getByRole('link', { name: '评论.zip', exact: true }).waitFor()
  await updated.getByRole('button', { name: '编辑评论' }).click()
  await inlineComment.getByRole('button', { name: '源码', exact: true }).click()
  await inlineComment.getByRole('textbox', { name: '评论内容 Markdown 源码' }).fill('**已修订的讨论**')
  await screenshot('inline-comment-edit.png', updated)
  await inlineComment.getByRole('button', { name: '预览', exact: true }).click()
  await inlineComment.locator('strong').filter({ hasText: '已修订的讨论' }).waitFor()
  await page.getByRole('button', { name: '编辑标题', exact: true }).click()
  await page.getByRole('button', { name: '继续编辑', exact: true }).click()
  await page.getByRole('button', { name: '继续编辑', exact: true }).waitFor({ state: 'hidden' })
  await page.keyboard.press('F5')
  await inlineComment.getByRole('button', { name: '保存评论' }).click()
  await inlineComment.waitFor({ state: 'hidden' })
  await updated.getByText('已修订的讨论', { exact: true }).waitFor()
  assert.equal(comments.find(comment => comment.id === postedId).body, '**已修订的讨论**')
  assert.equal(await commentEditor.getByRole('textbox').innerText(), '另一个待发表的评论')
  const count = await page.locator('.timeline-entry.comment').count()
  await updated.getByRole('button', { name: '删除评论' }).click()
  await page.getByRole('button', { name: '取消', exact: true }).click()
  assert.equal(await page.locator('.timeline-entry.comment').count(), count)
  await updated.getByRole('button', { name: '删除评论' }).click()
  await page.getByRole('button', { name: '确认删除', exact: true }).click()
  await updated.waitFor({ state: 'detached' })
  assert.equal(await page.locator('.timeline-entry.comment').count(), count - 1)
  assert.equal(comments.some(comment => comment.id === postedId), false)
  await page.getByRole('button', { name: '连接设置' }).click()
  await page.getByRole('button', { name: '放弃评论', exact: true }).click()
  await dialog.getByRole('button', { name: '退出登录', exact: true }).click()
  await page.getByRole('button', { name: '连接 Gitea 仓库' }).waitFor()
  // Multiple repositories may contain identical project, milestone and issue IDs.
  await page.getByRole('button', { name: '连接 Gitea 仓库' }).click()
  await dialog.locator('input[type=password]').fill('web-fixture-secret')
  await dialog.getByRole('button', { name: '测试连接' }).click()
  await dialog.getByText(/连接成功/).waitFor()
  await dialog.locator('.el-form-item').filter({ hasText: 'Git 仓库' }).locator('.el-select').click()
  await page.getByRole('option', { name: 'team/other', exact: true }).click()
  await dialog.getByRole('button', { name: '保存并连接' }).click()
  await page.waitForFunction(() => document.querySelectorAll('.tree-node.repository').length === 2)
  const secondRow = page.locator('.tree-node.issue[data-repo="team/other"][data-issue-number="1"]')
  await secondRow.click()
  await page.getByRole('heading', { name: '第二仓库同编号工作', exact: true }).waitFor()
  const ownComment = page.locator('.timeline-entry.comment[data-event-id="1"]')
  const otherComment = page.locator('.timeline-entry.comment[data-event-id="2"]')
  await otherComment.getByText(pinyinUser.login, { exact: true }).waitFor()
  for (const name of ['编辑评论', '删除评论']) {
    await ownComment.getByRole('button', { name }).waitFor()
    assert.equal(await otherComment.getByRole('button', { name }).count(), 0)
  }
  assert.equal(await page.locator('.timeline-entry.change').count(), 0)
  await page.getByRole('button', { name: '编辑标题', exact: true }).click()
  const multiEditor = page.getByRole('region', { name: '编辑工作内容 #1', exact: true })
  assert.equal(await multiEditor.locator('.issue-body-editor').count(), 0)
  await page.waitForFunction(() => document.activeElement?.getAttribute('placeholder') === '描述需要完成的工作')
  await multiEditor.locator('input').first().fill('第二仓库修改验证')
  await multiEditor.getByRole('button', { name: '保存', exact: true }).click()
  await multiEditor.waitFor({ state: 'hidden' })
  await page.getByRole('heading', { name: '第二仓库修改验证', exact: true }).waitFor()
  assert.equal(issue.title, 'Web 模式编辑已验证')
  assert.equal(secondIssue.title, '第二仓库修改验证')
  await page.locator('.tree-node.issue[data-repo="team/web"][data-issue-number="1"]').click()
  await page.getByRole('heading', { name: issue.title, exact: true }).waitFor()
  const moderatedComment = page.locator('.timeline-entry.comment[data-event-id="9001"]')
  for (const name of ['编辑评论', '删除评论']) await moderatedComment.getByRole('button', { name }).waitFor()
  await page.reload()
  await page.waitForFunction(() => document.querySelectorAll('.tree-node.repository').length === 2)
  await screenshot('multi-repository.png')
  const onlyMine = page.getByRole('checkbox', { name: '指派给我', exact: true })
  await page.locator('.only-mine-filter').click()
  const mineCount = [...issues, secondIssue].filter(item => item.state === 'open' && item.assignees?.some(person => person.login === user.login)).length
  await page.waitForFunction(count => document.querySelectorAll('.tree-node.issue').length === count, mineCount)
  assert.equal(await page.locator('.assignee-select input').isDisabled(), true)
  const multiFilterKey = filterKey(['team/web', 'team/other'])
  assert.equal(await page.evaluate(key => JSON.parse(localStorage.getItem(key)).onlyMine, multiFilterKey), true)
  await chooseTheme('暗色')
  const assigneeBackground = () => page.locator('.assignee-select .el-select__wrapper').evaluate(element => getComputedStyle(element).backgroundColor)
  const lockedAssigneeBackground = await assigneeBackground()
  await page.getByRole('button', { name: '连接设置', exact: true }).click()
  const lockedSettings = page.getByRole('dialog', { name: '连接 Gitea', exact: true })
  await lockedSettings.waitFor()
  assert.equal(lockedAssigneeBackground, await lockedSettings.locator('.locked-connection .el-select__wrapper.is-disabled').evaluate(element => getComputedStyle(element).backgroundColor))
  await lockedSettings.getByRole('button', { name: '完成', exact: true }).click()
  await lockedSettings.waitFor({ state: 'hidden' })
  await screenshot('assignee-readonly-dark.png')
  await chooseTheme('亮色')
  assert.notEqual(await assigneeBackground(), lockedAssigneeBackground)
  await chooseTheme('暗色')
  await page.reload()
  await page.waitForFunction(count => document.querySelectorAll('.tree-node.issue').length === count, mineCount)
  assert.equal(await onlyMine.isChecked(), true)
  await page.locator('.only-mine-filter').click()
  assert.equal(await page.evaluate(key => JSON.parse(localStorage.getItem(key)).onlyMine, multiFilterKey), false)
  assert.equal(await page.locator('.assignee-select input').isDisabled(), false)
  assert.notEqual(await assigneeBackground(), lockedAssigneeBackground)
  user.full_name = ''
  await page.reload()
  await page.waitForFunction(() => document.querySelectorAll('.tree-node.repository').length === 2)
  assert.equal(await page.locator('.connected-user>span').textContent(), user.login)
  assert.equal(await onlyMine.isChecked(), false)
  assert.equal(await page.evaluate(() => document.body.scrollWidth <= window.innerWidth), true)
  const leaf = page.locator('.tree-node.issue[data-repo="team/web"][data-issue-number="1"]')
  await leaf.click()
  const metadata = page.locator('.metadata-grid')
  const field = name => metadata.getByRole('button', { name: `编辑${name}`, exact: true })
  const metadataRows = () => metadata.locator(':scope > div').evaluateAll(rows => rows.map(row => {
    const { top, height } = row.getBoundingClientRect()
    return [top - row.parentElement.getBoundingClientRect().top, height]
  }))
  async function openMetadata(name) {
    await metadata.scrollIntoViewIfNeeded()
    const before = await metadataRows()
    await field(name).click()
    await metadata.locator('.metadata-overlay input').first().waitFor()
    assert.ok(await metadata.locator('.metadata-overlay').evaluate(el => el.offsetWidth <= 224 && el.offsetWidth <= el.parentElement.clientWidth))
    assert.deepEqual(await metadataRows(), before, `编辑${name}时各行应保持原位`)
  }
  async function selectMetadata(name, option) {
    await openMetadata(name)
    const before = { writes, issueReads }
    await page.getByRole('option', { name: option, exact: true }).click()
    assert.deepEqual({ writes, issueReads }, before)
    await finishMetadata.click()
    await metadata.locator('button:not(:disabled)').first().waitFor()
    assert.equal(writes, before.writes + (name === '标签' ? 2 : 1))
  }
  const draft = page.locator('.comment-editor .ProseMirror')
  await draft.fill('修改字段时保留评论草稿')
  await openMetadata('所属项目')
  const beforeProject = { writes, issueReads }
  await page.getByRole('option', { name: otherProject.title, exact: true }).click()
  await page.keyboard.press('Escape')
  await field('所属项目').waitFor()
  assert.deepEqual({ writes, issueReads }, beforeProject)
  await selectMetadata('所属项目', otherProject.title)
  assert.equal(issue.project_id, otherProject.id)
  await selectMetadata('里程碑', '未分配里程碑')
  assert.equal(issue.milestone, null)
  await openMetadata('负责人')
  const beforeAssignees = { writes, issueReads }
  await clearSelection.click()
  await page.getByRole('option', { name: '倪加奇 (fixture-person)', exact: true }).click()
  await page.getByRole('option', { name: user.login, exact: true }).click()
  await screenshot('inline-assignees.png', page.locator('.el-select-dropdown.metadata-picker:visible'))
  await cancelMetadata.click()
  assert.deepEqual({ writes, issueReads }, beforeAssignees)
  await selectMetadata('负责人', `${pinyinUser.full_name} (${pinyinUser.login})`)
  assert.ok(issue.assignees.some(person => person.login === pinyinUser.login))
  const label = labels.find(item => !item.is_archived && !issue.labels.some(assigned => assigned.id === item.id))
  failNextLabels = true
  await selectMetadata('标签', label.name)
  await page.getByText('标签保存结果待确认，请核对最新值。').waitFor()
  assert.ok(!issue.labels.some(assigned => assigned.id === label.id))
  await selectMetadata('标签', label.name)
  assert.ok(issue.labels.some(assigned => assigned.id === label.id))
  await openMetadata('截止时间')
  const inlineDate = metadata.getByPlaceholder('选择截止日期')
  await inlineDate.fill('2026-11-12')
  await inlineDate.press('Enter')
  await finishMetadata.click()
  await field('截止时间').getByText('2026-11-12').waitFor()
  await leaf.getByText('剩余 1 天', { exact: true }).waitFor()
  assert.equal(await draft.textContent(), '修改字段时保留评论草稿')
  await leaf.click()
  await page.getByRole('button', { name: '放弃评论', exact: true }).click()
  await field('截止时间').getByText('2026-11-12').waitFor()
  assert.equal(await field('所属项目').innerText(), otherProject.title)
  await field('截止时间').click()
  await inlineDate.hover()
  await metadata.locator('.el-date-editor .clear-icon').click()
  await finishMetadata.click()
  await field('截止时间').getByText('未设置').waitFor()
  assert.equal(issue.due_date, null)
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({ mode, login: true, repositorySelectionBeforeLogin: true, repositoryLockedAfterLogin: true, tree: { expandCollapse: true, projectFilter: true, assigneesAndLabels: true, milestoneCreate: true, contextClose: true, otherDetailDraftPreserved: true }, editing: true, comments: true, attachments: true, deadlines: true, reload: true, logout: true, rendererErrors: errors }, null, 2))
}
try {
  await runWorkflows()
} catch (error) {
  if (page) await screenshot(`smoke-${mode}-failure.png`).catch(() => {})
  throw error
} finally {
  if (application) {
    await application.evaluate(({ BrowserWindow }) => { for (const window of BrowserWindow.getAllWindows()) window.destroy() }).catch(() => {})
    await application.close().catch(() => {})
  }
  await browser?.close()
  await vite?.close()
  if (server && server.exitCode === null && !server.signalCode) {
    const stopped = once(server, 'exit')
    server.kill()
    await stopped
  }
  await new Promise(resolve => mock.close(resolve))
}



