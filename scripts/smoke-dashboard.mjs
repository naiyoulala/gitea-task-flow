import { createServer } from 'vite'
import { chromium } from 'playwright'
import { mkdir, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'

// Mock the entire bridge so no real Gitea data or connection settings are touched.
const user = { id: 1, login: 'dashboard', full_name: '看板测试成员' }
const repositories = ['alpha', 'beta'].map((name, index) => ({ id: index + 1, name, full_name: `test/${name}`, owner: user, has_issues: true, archived: false }))
const config = { baseUrl: 'https://example.test', username: user.login, repository: 'test/alpha', selectedRepositories: repositories.map(repo => repo.full_name), hasPassword: true, remember: false }
const projects = [{ id: 1, title: '平台建设' }, { id: 2, title: '交付协作' }]
const milestones = [{ id: 1, title: '需求梳理' }, { id: 2, title: '开发与联调' }, { id: 3, title: '交付验收' }]
const labels = [{ id: 1, name: '紧急', color: 'e53935' }, { id: 2, name: '协作', color: '27845f' }, { id: 3, name: '完整显示的第三个标签', color: '456fc3' }]
const titles = ['整理需求清单并确认本周交付范围', '完成接口联调与异常场景验证', '同步项目进展与待解决问题', '检查跨仓库协作流程与权限', '汇总验收结果并补充操作说明', '这是一条需要完整展示的长标题：确认所有负责人和标签都能显示，并检查连续字符ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789不会超出卡片']
function snapshot(repository, size = 24) {
  return { repository, projects, milestones, labels, assignees: [user], localChanges: { revision: 1, items: { 1: { kind: 'new', body: false, comments: false }, 2: { kind: 'changed', body: true, comments: true } } },
    issues: Array.from({ length: size }, (_, index) => ({ id: index + 1, number: index + 1, title: `${repository.name} · ${titles[index % titles.length]}`, body: '模拟工作说明', project_id: index < size / 2 ? 1 : 2, milestone: milestones[index % 3], state: index % 7 === 6 ? 'closed' : 'open', assignees: index % 4 ? [user] : [], labels: index % 2 ? labels : [], user, comments: 0, created_at: new Date().toISOString(), updated_at: new Date().toISOString(), html_url: 'https://example.test' })) }
}
const snapshots = Object.fromEntries(repositories.map(repo => [repo.full_name, snapshot(repo)]))
const errors = [], requests = []
let vite, browser, page
try {
  await mkdir('test-results', { recursive: true })
  vite = await createServer({ configFile: resolve('vite.web.config.ts'), server: { port: 0, open: false }, logLevel: 'error' })
  await vite.listen()
  browser = await chromium.launch({ channel: 'msedge', headless: true })
  page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/__taskflow', async route => {
    const { method, args } = route.request().postDataJSON()
    requests.push({ method, args })
    let data
    if (method === 'config') data = config
    else if (method === 'connect') data = { config, user, repositories }
    else if (method === 'selectRepository') data = { context: { generation: 1, repo: args[0] }, snapshot: snapshots[args[0]] }
    else if (method === 'refresh') data = snapshots[args[0].repo]
    else if (method === 'detail') data = { issue: snapshots[args[0].repo].issues.find(issue => issue.number === args[1]), comments: [], changes: [] }
    else throw new Error(`Unexpected bridge method: ${method}`)
    await route.fulfill({ json: { ok: true, data } })
  })
  await page.goto(`http://127.0.0.1:${vite.httpServer.address().port}`)
  await page.locator('.tree-node.issue').first().waitFor()
  const toggle = page.getByRole('button', { name: '数据看板', exact: true })
  const cards = page.locator('.dashboard-issue')
  const waitCount = count => page.waitForFunction(count => document.querySelectorAll('.dashboard-issue').length === count, count)
  const openIssues = Object.values(snapshots).flatMap(s => s.issues).filter(issue => issue.state === 'open')
  const treeKeys = await page.locator('.tree-node.issue').evaluateAll(nodes => nodes.map(node => `${node.dataset.repo}:${node.dataset.issueNumber}`).sort())
  await page.getByRole('button', { name: '一键折叠', exact: true }).click()
  await toggle.click()
  await waitCount(openIssues.length)
  const projectBlocks = page.locator('.dashboard-group')
  assert.equal(await projectBlocks.count(), 4)
  for (const repository of repositories) for (const project of projects) {
    const block = page.locator(`.dashboard-group[data-project-key="${repository.full_name}:p:${project.id}"]`)
    const expected = snapshots[repository.full_name].issues.filter(issue => issue.state === 'open' && issue.project_id === project.id)
    assert.equal(await block.count(), 1)
    assert.equal(await block.locator('h2').count(), 1)
    assert.equal(await block.locator('.dashboard-milestone').count(), 3)
    assert.deepEqual(await block.locator('.dashboard-issue').evaluateAll(nodes => nodes.map(node => `${node.dataset.repo}:${node.dataset.issueNumber}`).sort()), expected.map(issue => `${repository.full_name}:${issue.number}`).sort())
    assert.equal(await block.evaluate(node => node.getClientRects().length), 1)
  }
  assert.equal(await page.locator('.workspace-panels').isVisible(), false)
  assert.deepEqual(await cards.evaluateAll(nodes => nodes.map(node => `${node.dataset.repo}:${node.dataset.issueNumber}`).sort()), treeKeys)
  assert.equal(await toggle.getAttribute('aria-pressed'), 'true')
  assert.equal((await toggle.innerText()).trim(), '')
  assert.ok((await toggle.boundingBox()).x < (await page.getByRole('button', { name: '刷新', exact: true }).boundingBox()).x)
  assert.equal(await page.locator('.dashboard-change').count(), 4)
  assert.ok(await page.locator('.dashboard-labels').getByText(labels[2].name, { exact: true }).count() > 0)
  // Both themes, full-document capture, and narrow viewport: no clipped titles or internal scrolling.
  for (const dark of [false, true]) {
    await page.evaluate(dark => document.documentElement.classList.toggle('dark', dark), dark)
    await page.screenshot({ path: resolve(`test-results/dashboard-${dark ? 'dark' : 'light'}.png`), fullPage: true, animations: 'disabled' })
    const downloadPromise = page.waitForEvent('download')
    await page.getByRole('button', { name: '导出 JPEG', exact: true }).click()
    const download = await downloadPromise
    assert.match(download.suggestedFilename(), /^数据看板-\d{8}-\d{6}\.jpg$/)
    const path = resolve(`test-results/dashboard-export-${dark ? 'dark' : 'light'}.jpg`)
    await download.saveAs(path)
    const bytes = await readFile(path)
    assert.equal(bytes.subarray(0, 3).toString('hex'), 'ffd8ff')
    const size = await page.evaluate(async base64 => {
      const image = new Image()
      image.src = `data:image/jpeg;base64,${base64}`
      await image.decode()
      const dashboard = document.querySelector('.work-dashboard')
      return { width: image.naturalWidth, height: image.naturalHeight, expectedWidth: dashboard.offsetWidth * 2, expectedHeight: dashboard.scrollHeight * 2 }
    }, bytes.toString('base64'))
    assert.equal(size.width, size.expectedWidth)
    assert.equal(size.height, size.expectedHeight)
    assert.ok(size.height > 960 * 2)
  }
  // Export the full page while zoomed out and scrolled: the JPEG retains readable CSS-pixel resolution.
  await page.evaluate(() => window.taskflow.setZoom(50))
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
  const zoomDownload = page.waitForEvent('download')
  await page.getByRole('button', { name: '导出 JPEG', exact: true }).click()
  await (await zoomDownload).saveAs(resolve('test-results/dashboard-export-50.jpg'))
  await page.evaluate(() => window.taskflow.setZoom(100))
  await page.waitForFunction(() => !document.querySelector('.dashboard-actions .el-button.is-loading'))
  // Save cancellation and failure must leave the export control available for retry.
  await page.evaluate(() => {
    window.originalDashboardSave = window.taskflow.saveDashboardImage
    window.taskflow.saveDashboardImage = async () => ({ ok: false, error: { code: 'EXPORT', message: '模拟保存失败' } })
  })
  await page.getByRole('button', { name: '导出 JPEG', exact: true }).click()
  await page.getByText('模拟保存失败', { exact: true }).waitFor()
  await page.waitForFunction(() => !document.querySelector('.dashboard-actions .el-button.is-loading'))
  await page.evaluate(() => { window.taskflow.saveDashboardImage = async () => ({ ok: true, data: false }) })
  await page.getByRole('button', { name: '导出 JPEG', exact: true }).click()
  await page.waitForFunction(() => !document.querySelector('.dashboard-actions .el-button.is-loading'))
  await page.evaluate(() => { window.taskflow.saveDashboardImage = window.originalDashboardSave; delete window.originalDashboardSave })
  for (const width of [975, 675]) {
    await page.setViewportSize({ width, height: 871 })
    await page.waitForFunction(() => document.querySelector('.app-header').getBoundingClientRect().right <= innerWidth + 1)
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
    assert.equal(await cards.evaluateAll(nodes => nodes.every(node => node.scrollWidth <= node.clientWidth && node.querySelector('.dashboard-issue-title').scrollHeight <= node.querySelector('.dashboard-issue-title').clientHeight)), true)
    assert.equal(await page.locator('.work-dashboard').evaluate(node => node.scrollHeight <= node.clientHeight), true)
  }
  await page.setViewportSize({ width: 1440, height: 960 })
  await page.getByRole('button', { name: '返回工作目录', exact: true }).click()
  assert.equal(await page.locator('.tree-node.issue:visible').count(), 0)
  await page.getByRole('button', { name: '一键展开', exact: true }).click()
  await page.locator('.tree-node.issue').first().click()
  await page.locator('.comment-editor textarea').fill('切换看板保留的评论草稿')
  await toggle.click()
  await toggle.click()
  assert.equal(await page.locator('.comment-editor textarea').inputValue(), '切换看板保留的评论草稿')
  await page.locator('.comment-editor textarea').fill('')
  // A project selected in the directory is shared with the dashboard and survives return.
  await page.locator('.tree-project-filter .el-select').click()
  await page.getByRole('option', { name: 'beta-平台建设', exact: true }).click()
  await toggle.click()
  await waitCount(snapshots['test/beta'].issues.filter(issue => issue.state === 'open' && issue.project_id === 1).length)
  assert.ok((await cards.evaluateAll(nodes => nodes.map(node => node.dataset.repo))).every(repo => repo === 'test/beta'))
  await page.locator('.dashboard-actions .el-select').click()
  await page.getByRole('listbox', { name: '看板筛选项目', exact: true }).getByRole('option', { name: 'alpha-交付协作', exact: true }).click()
  assert.ok((await cards.evaluateAll(nodes => nodes.map(node => node.dataset.repo))).every(repo => repo === 'test/alpha'))
  const search = page.getByRole('textbox', { name: '搜索工作内容', exact: true })
  await search.fill('不存在的工作内容')
  await page.getByText('没有符合筛选的工作内容，可调整顶部筛选或项目范围', { exact: true }).waitFor()
  await waitCount(0)
  assert.equal(await page.getByRole('button', { name: '导出 JPEG', exact: true }).isDisabled(), true)
  await search.fill('接口联调')
  await waitCount(snapshots['test/alpha'].issues.filter(issue => issue.state === 'open' && issue.project_id === 2 && issue.title.includes('接口联调')).length)
  await search.fill('')
  await page.getByRole('button', { name: '返回工作目录', exact: true }).click()
  assert.ok((await page.locator('.tree-project-filter').innerText()).includes('alpha-交付协作'))
  await toggle.click()
  const picker = page.locator('.dashboard-actions .el-select')
  await picker.hover(); await picker.locator('.el-select__clear').click()
  await waitCount(openIssues.length)
  // Same issue numbers in different repositories must open the correct detail.
  await page.locator('.dashboard-issue[data-repo="test/beta"][data-issue-number="1"]').click()
  await page.getByRole('heading', { name: snapshots['test/beta'].issues[0].title, exact: true }).waitFor()
  assert.equal(requests.filter(request => request.method === 'detail').at(-1).args[0].repo, 'test/beta')
  await toggle.click()
  await page.locator('.state-select').click()
  await page.getByRole('option', { name: '全部状态', exact: true }).click()
  await waitCount(48)
  assert.equal(await page.locator('.dashboard-issue.closed').count(), 6)
  await page.locator('.state-select').click()
  await page.getByRole('option', { name: '未关闭', exact: true }).click()
  await waitCount(openIssues.length)
  // Directory virtualization must never omit work from the dashboard.
  snapshots['test/alpha'] = snapshot(repositories[0], 360)
  await page.getByRole('button', { name: '刷新', exact: true }).click()
  const largeCount = Object.values(snapshots).flatMap(s => s.issues).filter(issue => issue.state === 'open').length
  await waitCount(largeCount)
  assert.equal(await cards.evaluateAll(nodes => new Set(nodes.map(node => `${node.dataset.repo}:${node.dataset.issueNumber}`)).size), largeCount)
  const largeDownload = page.waitForEvent('download')
  await page.getByRole('button', { name: '导出 JPEG', exact: true }).click()
  const largePath = resolve('test-results/dashboard-export-large.jpg')
  await (await largeDownload).saveAs(largePath)
  const largeSize = await page.evaluate(async base64 => {
    const image = new Image()
    image.src = `data:image/jpeg;base64,${base64}`
    await image.decode()
    const dashboard = document.querySelector('.work-dashboard')
    return { width: image.naturalWidth, height: image.naturalHeight, ratio: dashboard.offsetWidth / dashboard.scrollHeight }
  }, (await readFile(largePath)).toString('base64'))
  assert.ok(largeSize.width * largeSize.height <= 32_000_000)
  assert.ok(largeSize.height <= 16384)
  assert.ok(Math.abs(largeSize.width / largeSize.height - largeSize.ratio) < 0.001)
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({ dashboard: true, oneBlockPerProject: true, jpegExport: { themes: true, zoom50: true, retry: true, largeSize }, filters: true, crossRepository: true, draftAndExpansionPreserved: true, themes: true, responsive: true, allRendered: largeCount, errors }))
} catch (error) {
  await page?.screenshot({ path: resolve('test-results/dashboard-failure.png'), fullPage: true }).catch(() => {})
  throw error
} finally { await browser?.close(); await vite?.close() }
