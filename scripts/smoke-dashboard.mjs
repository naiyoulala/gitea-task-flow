import { createServer } from 'vite'
import { chromium } from 'playwright'
import { mkdir, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'

// Mock the entire bridge so no real Gitea data or connection settings are touched.
const user = { id: 1, login: 'dashboard', full_name: '看板测试成员' }
const reviewer = { id: 2, login: 'reviewer', full_name: '复核成员' }
const repositories = ['alpha', 'beta'].map((name, index) => ({ id: index + 1, name, full_name: `test/${name}`, owner: user, has_issues: true, archived: false }))
const config = { baseUrl: 'https://example.test', username: user.login, repository: 'test/alpha', selectedRepositories: repositories.map(repo => repo.full_name), hasPassword: true, remember: false }
const projects = [{ id: 1, title: '平台建设' }, { id: 2, title: '交付协作' }]
const milestones = [{ id: 1, title: '需求梳理' }, { id: 2, title: '开发与联调' }, { id: 3, title: '交付验收' }]
const labels = [{ id: 1, name: '紧急', color: 'e53935' }, { id: 2, name: '协作', color: '27845f' }, { id: 3, name: '完整显示的第三个标签', color: '456fc3' }]
const titles = ['整理需求清单并确认本周交付范围', '完成接口联调与异常场景验证', '同步项目进展与待解决问题', '检查跨仓库协作流程与权限', '汇总验收结果并补充操作说明', '这是一条需要完整展示的长标题：确认所有负责人和标签都能显示，并检查连续字符ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789不会超出卡片']
const today = new Date()
today.setHours(12, 0, 0, 0)
function dueIn(days) {
  return new Date(Date.UTC(today.getFullYear(), today.getMonth(), today.getDate() + days)).toISOString()
}
const deadlines = { 1: dueIn(-1), 2: dueIn(6), 3: dueIn(0), 4: dueIn(7), 7: dueIn(-3) }
function snapshot(repository, size = 24) {
  return { repository, projects, milestones, labels, assignees: [user, reviewer], localChanges: { revision: 1, items: { 1: { kind: 'new', body: false, comments: false }, 2: { kind: 'changed', body: true, comments: true } } },
    issues: Array.from({ length: size }, (_, index) => ({ id: index + 1, number: index + 1, title: `${repository.name} · ${titles[index % titles.length]}`, body: '模拟工作说明', project_id: index < size / 2 ? 1 : 2, milestone: milestones[index % 3], state: index % 7 === 6 ? 'closed' : 'open', assignees: index % 4 ? index % 4 === 1 ? [reviewer] : [user, reviewer] : [], labels: index % 2 ? labels : [], user, comments: 0, created_at: new Date().toISOString(), updated_at: new Date().toISOString(), html_url: 'https://example.test' })) }
}
const snapshots = Object.fromEntries(repositories.map(repo => [repo.full_name, snapshot(repo)]))
for (const workspace of Object.values(snapshots)) {
  for (const issue of workspace.issues) issue.due_date = deadlines[issue.number] ?? null
}
const errors = [], requests = []
let vite, browser, page
try {
  await mkdir('test-results', { recursive: true })
  vite = await createServer({ configFile: resolve('vite.web.config.ts'), server: { port: 0, open: false }, logLevel: 'error' })
  await vite.listen()
  browser = await chromium.launch({ channel: 'msedge', headless: true })
  page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
  await page.clock.setFixedTime(today)
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/__taskflow', async route => {
    const { method, args } = route.request().postDataJSON()
    requests.push({ method, args })
    let data
    if (method === 'config') data = config
    else if (method === 'connect') data = { config, user, repositories }
    else if (method === 'selectRepository') data = { context: { generation: 1, repo: args[0] }, snapshot: snapshots[args[0]] }
    else if (method === 'refresh') data = snapshots[args[0].repo]
    else if (method === 'issueSearchFields') data = []
    else if (method === 'detail') data = { issue: snapshots[args[0].repo].issues.find(issue => issue.number === args[1]), comments: [], changes: [] }
    else throw new Error(`Unexpected bridge method: ${method}`)
    await route.fulfill({ json: { ok: true, data } })
  })
  await page.goto(`http://127.0.0.1:${vite.httpServer.address().port}`)
  await page.locator('.tree-node.issue').first().waitFor()
  const toggle = page.getByRole('button', { name: '数据看板', exact: true })
  const cards = page.locator('.dashboard-issue')
  const card = number => page.locator(`.dashboard-issue[data-repo="test/alpha"][data-issue-number="${number}"]`)
  const treeColors = {}
  for (const dark of [false, true]) {
    await page.evaluate(dark => document.documentElement.classList.toggle('dark', dark), dark)
    treeColors[dark] = await Promise.all([1, 2, 3, 4].map(number => page.locator(`.tree-node.issue[data-repo="test/alpha"][data-issue-number="${number}"] .issue-deadline > span`)
      .evaluate(node => getComputedStyle(node).backgroundColor)))
    const [overdue, soon, today, future] = treeColors[dark]
    assert.notEqual(overdue, soon)
    assert.equal(today, soon)
    assert.equal(future, 'rgba(0, 0, 0, 0)')
    assert.notEqual(overdue, future)
    assert.notEqual(soon, future)
    await page.locator('.tree-panel').screenshot({ path: resolve(`test-results/tree-deadline-badges-${dark ? 'dark' : 'light'}.png`), animations: 'disabled' })
  }
  const waitCount = count => page.waitForFunction(count => document.querySelectorAll('.dashboard-issue').length === count, count)
  const checkSelectionColors = async (selector, dark) => {
    const colors = await page.locator(selector).evaluateAll(nodes => nodes.map(node => {
      const style = getComputedStyle(node)
      return { background: style.backgroundColor, color: style.color }
    }))
    assert.ok(colors.length > 0, selector)
    for (const color of colors) {
      if (dark) assert.deepEqual(color, { background: 'rgba(64, 158, 255, 0.22)', color: 'rgb(142, 157, 180)' })
      else assert.notEqual(color.background, 'rgba(64, 158, 255, 0.22)')
    }
  }
  const openIssues = Object.values(snapshots).flatMap(s => s.issues).filter(issue => issue.state === 'open')
  const treeKeys = await page.locator('.tree-node.issue').evaluateAll(nodes => nodes.map(node => `${node.dataset.repo}:${node.dataset.issueNumber}`).sort())
  const deadlineSelect = page.locator('.deadline-select')
  for (const [label, numbers] of [
    ['所有截止日期', [1, 2, 3, 4]], ['小于7天', [1, 2, 3]],
    ['今天截止', [1, 3]], ['已逾期', [1]]
  ]) {
    await deadlineSelect.click()
    await page.getByRole('option', { name: label, exact: true }).click()
    const expected = repositories.flatMap(repo => numbers.map(number => repo.full_name + ':' + number)).sort()
    const keys = nodes => nodes.map(node => node.dataset.repo + ':' + node.dataset.issueNumber).sort()
    assert.deepEqual(await page.locator('.tree-node.issue').evaluateAll(keys), expected)
    await toggle.click()
    await waitCount(expected.length)
    assert.deepEqual(await cards.evaluateAll(keys), expected)
    await toggle.click()
  }
  await deadlineSelect.hover()
  await deadlineSelect.locator('.el-select__clear').click()
  assert.equal(await page.locator('.tree-node.issue').count(), treeKeys.length)
  const labelTrigger = page.locator('.label-filter-trigger')
  const includeSelect = '.el-select:has(#label-filter-included)'
  const excludeSelect = '.el-select:has(#label-filter-excluded)'
  const chooseMany = async (selector, names) => {
    const picker = page.locator(selector)
    const isLabel = selector === includeSelect || selector === excludeSelect
    await picker.click()
    const dropdown = isLabel ? picker : page.locator('.el-select-dropdown:visible')
    for (const name of names) await dropdown.getByRole('option', { name, exact: true }).click()
    await page.keyboard.press('Escape')
  }
  const clearSelect = async selector => {
    const select = page.locator(selector)
    await select.hover(); await select.locator('.el-select__clear').click()
  }
  // Both repositories use the same label names and IDs.
  await labelTrigger.click()
  await chooseMany(excludeSelect, ['beta/紧急'])
  const expectedKeys = matches => repositories.flatMap(repo => snapshots[repo.full_name].issues
    .filter(issue => issue.state === 'open' && matches(repo.name, issue))
    .map(issue => repo.full_name + ':' + issue.number)).sort()
  const keys = nodes => nodes.map(node => node.dataset.repo + ':' + node.dataset.issueNumber).sort()
  const treeIssues = page.locator('.tree-node.issue')
  assert.deepEqual(await treeIssues.evaluateAll(keys), expectedKeys((repo, issue) => repo === 'alpha' || !issue.labels.length))
  await chooseMany(includeSelect, ['alpha/紧急', 'beta/协作'])
  const alphaLabelled = expectedKeys((repo, issue) => repo === 'alpha' && issue.labels.length)
  assert.deepEqual(await treeIssues.evaluateAll(keys), alphaLabelled)
  assert.equal(await labelTrigger.innerText(), '含 2 · 排 1')
  await labelTrigger.click()
  await page.reload()
  await labelTrigger.getByText('含 2 · 排 1').waitFor()
  assert.deepEqual(await treeIssues.evaluateAll(keys), alphaLabelled)
  await toggle.click()
  await waitCount(alphaLabelled.length)
  assert.deepEqual(await cards.evaluateAll(keys), alphaLabelled)
  await page.setViewportSize({ width: 600, height: 871 })
  await page.getByRole('button', { name: '更多筛选', exact: true }).hover()
  await page.locator('.toolbar-overflow-content .label-filter-trigger').click()
  await page.waitForFunction(() => {
    const panel = document.querySelector('.label-filter-panel')?.closest('.el-popover')
    return panel && getComputedStyle(panel).opacity === '1'
  })
  const narrowInclude = page.locator(includeSelect)
  await narrowInclude.getByRole('combobox').fill('beta/紧急')
  await narrowInclude.getByRole('option', { name: 'beta/紧急', exact: true }).click()
  await page.keyboard.press('Escape')
  assert.equal(await labelTrigger.innerText(), '含 3')
  await waitCount(expectedKeys((repo, issue) => issue.labels.length).length)
  await labelTrigger.click()
  const clearFilters = page.getByRole('button', { name: '清除所有筛选', exact: true })
  assert.equal(await clearFilters.innerText(), '')
  await clearFilters.click()
  await page.setViewportSize({ width: 1440, height: 960 })
  await page.locator('.header-filters .label-filter-trigger').getByText('全部标签').waitFor()
  await waitCount(openIssues.length)
  await page.reload()
  await treeIssues.first().waitFor()
  assert.deepEqual(await treeIssues.evaluateAll(keys), treeKeys)
  await page.getByRole('button', { name: '一键折叠', exact: true }).click()
  await toggle.click()
  await waitCount(openIssues.length)
  const projectBlocks = page.locator('.dashboard-group')
  assert.equal(await projectBlocks.count(), 4)
  for (const [width, columns] of [[1602, 4], [1050, 3], [600, 1]]) {
    await page.setViewportSize({ width, height: 960 })
    await page.waitForFunction(count => new Set([...document.querySelectorAll('.dashboard-group')].map(block => block.offsetLeft)).size === count, columns)
    const positions = await projectBlocks.evaluateAll(blocks => blocks.map(block => ({ left: block.offsetLeft, top: block.offsetTop, height: block.offsetHeight })))
    const bottoms = new Map(positions.slice(0, columns).map(card => [card.left, card.top + card.height]))
    for (const card of positions.slice(columns)) {
      assert.equal(card.top, Math.min(...bottoms.values()) + 14)
      assert.equal(card.top, bottoms.get(card.left) + 14)
      bottoms.set(card.left, card.top + card.height)
    }
  }
  await page.setViewportSize({ width: 1440, height: 960 })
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
  assert.deepEqual(await card(1).locator('xpath=ancestor::ul').locator('button').evaluateAll(nodes => nodes.map(node => Number(node.dataset.issueNumber))), [1, 4, 10])
  assert.equal(await card(1).locator('time').innerText(), `${deadlines[1].slice(0, 10)} · 已逾期 1 天`)
  assert.equal(await card(2).locator('time').innerText(), `${deadlines[2].slice(0, 10)} · 剩余 6 天`)
  assert.equal(await card(2).locator('time').getAttribute('data-tone'), 'soon')
  assert.equal(await card(4).locator('time').innerText(), `${deadlines[4].slice(0, 10)} 截止`)
  assert.equal(await card(4).locator('time').getAttribute('data-tone'), null)
  assert.equal(await card(10).locator('time').count(), 0)
  assert.ok(await page.locator('.dashboard-labels').getByText(labels[2].name, { exact: true }).count() > 0)
  // Settings stay centered in either view, including narrow windows and display zoom.
  for (const dashboard of [true, false]) {
    if (!dashboard) await toggle.click()
    await page.getByRole('button', { name: '连接设置', exact: true }).click()
    for (const dark of [true, false]) {
      await page.evaluate(dark => document.documentElement.classList.toggle('dark', dark), dark)
      await checkSelectionColors('.locked-connection .el-select__selected-item > .el-tag', dark)
    }
    for (const width of [1651, 675]) for (const zoom of [50, 100, 150]) {
      await page.setViewportSize({ width, height: 871 })
      await page.evaluate(zoom => window.taskflow.setZoom(zoom), zoom)
      await page.waitForFunction(() => {
        const rect = document.querySelector('.el-dialog').getBoundingClientRect()
        return Math.abs(rect.x + rect.width / 2 - innerWidth / 2) < 2 && Math.abs(rect.y + rect.height / 2 - innerHeight / 2) < 2
      })
      const bounds = await page.locator('.el-dialog').boundingBox()
      assert.ok(bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= width + 1 && bounds.y + bounds.height <= 872)
      if (dashboard && width === 1651 && zoom === 100) await page.screenshot({ path: resolve('test-results/settings-centered.png'), animations: 'disabled' })
    }
    await page.getByRole('button', { name: '完成', exact: true }).click()
    await page.locator('.el-dialog').waitFor({ state: 'hidden' })
    await page.evaluate(() => window.taskflow.setZoom(100))
    await page.setViewportSize({ width: 1440, height: 960 })
  }
  await toggle.click()
  // Both themes retain full-content JPEG export despite the bounded dashboard viewport.
  for (const dark of [false, true]) {
    await page.evaluate(dark => document.documentElement.classList.toggle('dark', dark), dark)
    for (const number of [1, 2, 3, 4]) {
      await card(number).hover()
      assert.equal(await card(number).locator('time > span').evaluate(node => getComputedStyle(node).backgroundColor), treeColors[dark][number - 1])
      assert.equal(await card(number).locator('time').evaluate(node => getComputedStyle(node).backgroundColor), 'rgba(0, 0, 0, 0)')
    }
    // An unmarked card due today uses the same card background as an ordinary future deadline.
    await page.mouse.move(10, 10)
    assert.equal(await card(3).evaluate(node => getComputedStyle(node).backgroundColor), await card(4).evaluate(node => getComputedStyle(node).backgroundColor))
    await card(1).focus()
    assert.equal(await card(1).locator('time > span').innerText(), '已逾期 1 天')
    await page.mouse.move(10, 10)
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
  // Export while zoomed out and scrolled without scrolling the export button into view.
  await page.evaluate(() => window.taskflow.setZoom(50))
  await page.locator('.workspace').evaluate(node => { node.scrollTop = node.scrollHeight })
  const zoomDownload = page.waitForEvent('download')
  await page.getByRole('button', { name: '导出 JPEG', exact: true }).evaluate(node => node.click())
  await (await zoomDownload).saveAs(resolve('test-results/dashboard-export-50.jpg'))
  await page.locator('.workspace').evaluate(node => { node.scrollTop = 0 })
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
  // Project IDs are repository-scoped; each selection contributes only its own issues.
  await chooseMany('.dashboard-actions .el-select', ['alpha-平台建设', 'beta-交付协作'])
  const projectExpected = repositories.flatMap(repository => snapshots[repository.full_name].issues.filter(issue => issue.state === 'open' && issue.project_id === (repository.name === 'alpha' ? 1 : 2)).map(issue => `${repository.full_name}:${issue.number}`)).sort()
  assert.deepEqual(await cards.evaluateAll(nodes => nodes.map(node => `${node.dataset.repo}:${node.dataset.issueNumber}`).sort()), projectExpected)
  await page.getByRole('button', { name: '返回工作目录', exact: true }).click()
  assert.deepEqual(await page.locator('.tree-project-filter .el-tag').allTextContents(), ['alpha-平台建设', 'beta-交付协作'])
  await checkSelectionColors('.tree-project-filter .el-select__selected-item > .el-tag', true)
  await toggle.click()
  await checkSelectionColors('.dashboard-actions .el-select__selected-item > .el-tag', true)
  await page.locator('.dashboard-actions .el-select__collapse-item').hover()
  await page.locator('.el-tag.in-tooltip:visible').first().waitFor()
  await checkSelectionColors('.el-tag.in-tooltip:visible', true)
  await page.mouse.move(10, 10)
  await clearSelect('.dashboard-actions .el-select')
  await waitCount(openIssues.length)
  await chooseMany('.milestone-select', ['alpha/需求梳理', 'beta/开发与联调'])
  const alphaMilestone = snapshots['test/alpha'].issues.filter(issue => issue.state === 'open' && issue.milestone.id === 1)
  const betaMilestone = snapshots['test/beta'].issues.filter(issue => issue.state === 'open' && issue.milestone.id === 2)
  const cardKeys = () => cards.evaluateAll(nodes => nodes.map(node => `${node.dataset.repo}:${node.dataset.issueNumber}`).sort())
  await waitCount(alphaMilestone.length + betaMilestone.length)
  assert.deepEqual(await cardKeys(), [...alphaMilestone.map(issue => 'test/alpha:' + issue.number), ...betaMilestone.map(issue => 'test/beta:' + issue.number)].sort())
  await labelTrigger.click()
  await chooseMany(includeSelect, ['beta/紧急', 'beta/协作'])
  await labelTrigger.click()
  const labelExpected = betaMilestone.filter(issue => issue.labels.length)
  await waitCount(labelExpected.length)
  assert.deepEqual(await cardKeys(), labelExpected.map(issue => 'test/beta:' + issue.number).sort())
  await chooseMany('.assignee-select', [user.full_name, reviewer.full_name])
  await waitCount(labelExpected.filter(issue => issue.assignees.length).length)
  await page.locator('.only-mine-filter').click()
  await waitCount(labelExpected.filter(issue => issue.assignees.some(person => person.login === user.login)).length)
  assert.equal(await page.locator('.assignee-select input').isDisabled(), true)
  const disabledTagColor = await page.locator('.assignee-select .el-select__selected-item > .el-tag').first()
    .evaluate(tag => getComputedStyle(tag).color)
  assert.equal(disabledTagColor, await page.locator('html').evaluate(root => getComputedStyle(root).color))
  await page.locator('.only-mine-filter').click()
  await waitCount(labelExpected.filter(issue => issue.assignees.length).length)
  for (const dark of [false, true]) {
    await page.evaluate(dark => document.documentElement.classList.toggle('dark', dark), dark)
    await checkSelectionColors('.header-filters .el-select__selected-item > .el-tag', dark)
    await page.screenshot({ path: resolve(`test-results/multi-select-${dark ? 'dark' : 'light'}.png`), animations: 'disabled' })
  }
  await labelTrigger.click()
  await clearSelect(includeSelect)
  await labelTrigger.click()
  for (const selector of ['.assignee-select', '.milestone-select']) await clearSelect(selector)
  await waitCount(openIssues.length)
  await page.getByRole('button', { name: '返回工作目录', exact: true }).click()
  assert.equal(await page.locator('.tree-node.issue:visible').count(), 0)
  await page.getByRole('button', { name: '一键展开', exact: true }).click()
  await page.locator('.tree-node.issue').first().click()
  await page.locator('.comment-editor .ProseMirror').fill('切换看板保留的评论草稿')
  await toggle.click()
  await toggle.click()
  assert.equal(await page.locator('.comment-editor .ProseMirror').textContent(), '切换看板保留的评论草稿')
  await page.locator('.comment-editor .ProseMirror').press('ControlOrMeta+a')
  await page.keyboard.press('Backspace')
  // A project selected in the directory is shared with the dashboard and survives return.
  await page.locator('.tree-project-filter .el-select').click()
  await page.getByRole('option', { name: 'beta-平台建设', exact: true }).click()
  await page.keyboard.press('Escape')
  await toggle.click()
  await waitCount(snapshots['test/beta'].issues.filter(issue => issue.state === 'open' && issue.project_id === 1).length)
  assert.ok((await cards.evaluateAll(nodes => nodes.map(node => node.dataset.repo))).every(repo => repo === 'test/beta'))
  const markdownButton = page.getByRole('button', { name: '导出Markdown', exact: true })
  const [markdownDownload] = await Promise.all([page.waitForEvent('download'), markdownButton.click()])
  assert.match(markdownDownload.suggestedFilename(), /^数据看板-\d{8}-\d{6}\.md$/)
  const markdown = await readFile(await markdownDownload.path(), 'utf8')
  assert.ok(markdown.includes('仓库：test/beta'))
  assert.ok(!markdown.includes('test/alpha'))
  assert.deepEqual([...markdown.matchAll(/^- #(\d+) /gm)].map(match => match[1]), await cards.evaluateAll(nodes => nodes.map(node => node.dataset.issueNumber)))
  await clearSelect('.dashboard-actions .el-select')
  await page.locator('.dashboard-actions .el-select').click()
  await page.getByRole('listbox', { name: '看板筛选项目', exact: true }).getByRole('option', { name: 'alpha-交付协作', exact: true }).click()
  await page.keyboard.press('Escape')
  assert.ok((await cards.evaluateAll(nodes => nodes.map(node => node.dataset.repo))).every(repo => repo === 'test/alpha'))
  const search = page.getByRole('textbox', { name: '搜索工作内容', exact: true })
  await search.fill('不存在的工作内容')
  await page.getByText('没有符合筛选的工作内容，可调整顶部筛选或项目范围', { exact: true }).waitFor()
  await waitCount(0)
  assert.equal(await page.getByRole('button', { name: '导出 JPEG', exact: true }).isDisabled(), true)
  assert.equal(await markdownButton.isDisabled(), true)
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
  assert.equal(await card(7).locator('time').innerText(), `${deadlines[7].slice(0, 10)} 截止`)
  assert.equal(await card(7).locator('time').getAttribute('data-tone'), null)
  await page.locator('.state-select').click()
  await page.getByRole('option', { name: '未关闭', exact: true }).click()
  await waitCount(openIssues.length)
  // Directory virtualization must never omit work from the dashboard.
  snapshots['test/alpha'] = snapshot(repositories[0], 360)
  await page.getByRole('button', { name: '刷新', exact: true }).click()
  const largeCount = Object.values(snapshots).flatMap(s => s.issues).filter(issue => issue.state === 'open').length
  await waitCount(largeCount)
  assert.equal(await cards.evaluateAll(nodes => new Set(nodes.map(node => `${node.dataset.repo}:${node.dataset.issueNumber}`)).size), largeCount)
  // At each zoom level only the workspace scrolls; the toolbar stays at the viewport top.
  for (const zoom of [50, 100, 150]) {
    await page.evaluate(zoom => window.taskflow.setZoom(zoom), zoom)
    const headerBefore = await page.locator('.app-header').boundingBox()
    const scrollState = await page.locator('.workspace').evaluate(node => {
      node.scrollTop = node.scrollHeight
      const header = document.querySelector('.app-header').getBoundingClientRect()
      const documentScroll = document.scrollingElement
      return {
        scrolled: node.scrollTop > 0,
        belowHeader: node.getBoundingClientRect().top >= header.bottom - 1,
        documentFits: documentScroll.scrollHeight <= documentScroll.clientHeight + 1,
        documentTop: documentScroll.scrollTop,
        contentUnclipped: document.querySelector('.work-dashboard').scrollHeight <= document.querySelector('.work-dashboard').clientHeight
      }
    })
    assert.deepEqual(scrollState, { scrolled: true, belowHeader: true, documentFits: true, documentTop: 0, contentUnclipped: true })
    assert.deepEqual(await page.locator('.app-header').boundingBox(), headerBefore)
    if (zoom === 100) await page.screenshot({ path: resolve('test-results/dashboard-scrolled.png'), animations: 'disabled' })
  }
  await page.evaluate(() => window.taskflow.setZoom(100))
  const largeDownload = page.waitForEvent('download')
  await page.getByRole('button', { name: '导出 JPEG', exact: true }).evaluate(node => node.click())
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
