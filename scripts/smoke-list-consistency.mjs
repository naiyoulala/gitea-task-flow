import { createServer as createHttpServer } from 'node:http'
import { createServer as createViteServer } from 'vite'
import { chromium } from 'playwright'
import { mkdir, writeFile, mkdtemp } from 'node:fs/promises'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'

const user = { id: 1, login: 'consistency', full_name: '一致性测试用户' }
const authorization = 'Basic ' + Buffer.from('consistency:fixture-only-password').toString('base64')
const repoNames = ['test/alpha', 'test/beta']
const repositories = repoNames.map((full_name, index) => ({ id: index + 1, full_name, name: full_name.split('/')[1], owner: user, has_issues: true, archived: false }))
const projects = Array.from({ length: 4 }, (_, i) => ({ id: i + 1, title: `项目${i + 1}`, description: '', is_closed: false }))
const milestones = Array.from({ length: 5 }, (_, i) => ({ id: i + 1, title: `里程碑${i + 1}`, description: '', state: i === 4 ? 'closed' : 'open', due_on: null }))
const issuesByRepo = Object.fromEntries(repoNames.map((repo, r) => [repo, Array.from({ length: r ? 146 : 674 }, (_, i) => ({
  id: r * 10000 + i + 1, number: i + 1, title: `${repo} 工作 ${i + 1}`, body: '脱敏模拟内容', state: i % 2 ? 'closed' : 'open',
  project_id: i % 7 === 0 ? 0 : projects[i % projects.length].id, milestone: i % 9 === 0 ? null : milestones[i % milestones.length],
  assignees: i % 3 ? [user] : null, labels: [], user, created_at: '2025-01-01T00:00:00Z',
  updated_at: i % 5 === 0 ? '2026-06-01T00:00:00Z' : '2026-11-01T00:00:00Z', due_date: null, comments: 0,
  html_url: `https://example.test/${repo}/issues/${i + 1}`,
  ...(i % 97 === 0 ? { pull_request: {} } : {})
}))]))
const defaultRange = { since: '2026-10-11T16:00:00.000Z', before: '2026-11-12T15:59:59.999Z' }
// Inclusive boundaries, with one millisecond outside either endpoint.
for (const [i, updated_at] of [defaultRange.since, defaultRange.before, '2026-10-11T15:59:59.999Z', '2026-11-12T16:00:00.000Z'].entries()) {
  issuesByRepo[repoNames[0]].push({ ...issuesByRepo[repoNames[0]][1], id: 9000 + i, number: 9000 + i, title: `日期边界${i}`, updated_at })
}
let failPage = false, delayState = '', writes = 0
const calls = [], reports = [], rendererErrors = []
const snapshots = new Map()
const mock = createHttpServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost')
  const send = (data, status = 200) => { res.statusCode = status; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(data)) }
  if (req.headers.authorization !== authorization) return send({}, 401)
  if (req.method !== 'GET') { writes++; return send({}, 405) }
  const list = values => {
    const limit = Math.min(50, Number(url.searchParams.get('limit') || 50)), page = Number(url.searchParams.get('page') || 1)
    res.setHeader('X-Total-Count', String(values.length))
    send(values.slice((page - 1) * limit, page * limit))
  }
  if (url.pathname === '/api/v1/user') return send(user)
  if (url.pathname === '/api/v1/user/repos') return list(repositories)
  const repo = repoNames.find(repo => url.pathname.startsWith(`/api/v1/repos/${repo}`))
  if (!repo) return send({}, 404)
  if (url.pathname.endsWith('/issues')) {
    const state = url.searchParams.get('state'), since = url.searchParams.get('since'), before = url.searchParams.get('before')
    const page = Number(url.searchParams.get('page') || 1)
    const oracle = req.headers['x-consistency-oracle'] === 'true'
    calls.push({ repo, state, since, before, page, oracle, limit: Number(url.searchParams.get('limit')) })
    if (!oracle && failPage && repo === repoNames[1] && page === 2) { failPage = false; return send({}, 503) }
    if (!oracle && state === delayState) await new Promise(resolve => setTimeout(resolve, 350))
    else if (!oracle && page > 1) await new Promise(resolve => setTimeout(resolve, (5 - page % 5) * 5))
    const values = issuesByRepo[repo].filter(issue => (state === 'all' || issue.state === state) &&
      (url.searchParams.get('type') !== 'issues' || !issue.pull_request) &&
      (!since || Date.parse(issue.updated_at) >= Date.parse(since)) && (!before || Date.parse(issue.updated_at) <= Date.parse(before)))
    return list(values)
  }
  if (url.pathname.endsWith('/projects')) return list(projects)
  if (url.pathname.endsWith('/milestones')) return list(milestones)
  if (url.pathname.endsWith('/assignees')) return send([user])
  if (url.pathname.endsWith('/labels')) return list([])
  return send(repositories.find(item => item.full_name === repo))
})
let vite, browser, page
const normalized = (repo, issue) => ({ key: `${repo}#${issue.number}`, title: issue.title, state: issue.state })
const ordered = values => values.sort((a, b) => a.key.localeCompare(b.key))
async function oracle(state, range) {
  const result = []
  // Deliberately independent of GiteaClient.list: sequential 37-item pages until empty.
  for (const repo of repoNames) for (let page = 1; page < 100; page++) {
    const query = new URLSearchParams({ state, type: 'issues', limit: '37', page: String(page), ...(state === 'open' ? {} : range) })
    const response = await fetch(`http://127.0.0.1:${mock.address().port}/api/v1/repos/${repo}/issues?${query}`, { headers: { Authorization: authorization, 'X-Consistency-Oracle': 'true' } })
    assert.equal(response.status, 200)
    const values = await response.json()
    if (!values.length) break
    result.push(...values.map(issue => normalized(repo, issue)))
  }
  return ordered(result)
}
async function settled() { await page.waitForFunction(() => !document.querySelector('.tree-panel .el-loading-mask')) }
async function chooseState(state) {
  await page.locator('.state-select').click()
  await page.getByRole('option', { name: { open: '未关闭', all: '全部状态', closed: '已关闭' }[state], exact: true }).click()
  await settled()
}
async function collectRows() {
  const expand = page.getByRole('button', { name: '一键展开', exact: true })
  if (await expand.isEnabled()) await expand.click()
  const scroller = page.locator('.el-tree-virtual-list'), rows = new Map()
  if (await scroller.count()) await scroller.evaluate(el => { el.scrollTop = 0 })
  for (let step = 0; step < 500; step++) {
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    if (await scroller.count()) await page.waitForFunction(() => {
      const list = document.querySelector('.el-tree-virtual-list'), nodes = list.querySelectorAll('[role="treeitem"]')
      const first = nodes[0], last = nodes[nodes.length - 1]
      return !nodes.length || (first.offsetTop <= list.scrollTop && last.offsetTop + last.offsetHeight >= Math.min(list.scrollHeight, list.scrollTop + list.clientHeight) - 1)
    })
    const rendered = await page.locator('.tree-node.issue').evaluateAll(elements => elements.map(el => ({ key: `${el.dataset.repo}#${el.dataset.issueNumber}`, title: el.title, state: el.classList.contains('closed') ? 'closed' : 'open' })))
    assert.equal(new Set(rendered.map(row => row.key)).size, rendered.length, '单屏重复工作行')
    for (const row of rendered) {
      if (rows.has(row.key)) assert.deepEqual(rows.get(row.key), row)
      rows.set(row.key, row)
    }
    if (!await scroller.count()) break
    const atEnd = await scroller.evaluate(el => el.scrollTop + el.clientHeight >= el.scrollHeight - 1)
    if (atEnd) break
    await scroller.evaluate(el => { el.scrollTop += Math.max(42, Math.floor(el.clientHeight * 0.7)) })
    assert.ok(step < 499, '虚拟滚动未到达底部')
  }
  return ordered([...rows.values()])
}
async function compare(label, state, range = defaultRange) {
  const expected = await oracle(state, range), actual = await collectRows()
  const appRows = ordered([...snapshots].flatMap(([repo, snapshot]) => snapshot.issues.map(issue => normalized(repo, issue))))
  assert.deepEqual(appRows, expected, `${label}: 应用加载数据与独立 API 分页结果不一致`)
  const missing = expected.filter(row => !actual.some(item => item.key === row.key && item.title === row.title && item.state === row.state))
  const extra = actual.filter(row => !expected.some(item => item.key === row.key))
  assert.deepEqual({ missing, extra }, { missing: [], extra: [] }, `${label}: 界面与独立 API 分页结果不一致`)
  const count = Number((await page.locator('.panel-heading').first().innerText()).match(/(\d+) 项工作内容/)[1])
  assert.equal(count, expected.length, `${label}: 总数不一致`)
  reports.push({ scenario: label, state, api: expected.length, ui: actual.length, missing: 0, extra: 0, duplicates: 0 })
  console.log(JSON.stringify(reports.at(-1)))
  return actual
}
try {
  await new Promise(resolve => mock.listen(0, '127.0.0.1', resolve))
  await mkdir('test-results', { recursive: true })
  process.env.TASKFLOW_CHANGE_DATA = await mkdtemp(resolve('test-results/consistency-changes-'))
  vite = await createViteServer({ configFile: resolve('vite.web.config.ts'), server: { port: 0, open: false }, logLevel: 'error' })
  await vite.listen()
  browser = await chromium.launch({ channel: 'msedge', headless: true })
  page = await browser.newPage({ viewport: { width: 1651, height: 871 }, timezoneId: 'Asia/Shanghai' }); page.setDefaultTimeout(20000)
  page.on('pageerror', error => rendererErrors.push(error.message))
  page.on('response', async response => {
    if (!response.url().endsWith('/__taskflow')) return
    const request = response.request().postDataJSON()
    if (!['selectRepository', 'refresh'].includes(request.method)) return
    const result = await response.json()
    if (result.ok) {
      const snapshot = request.method === 'selectRepository' ? result.data.snapshot : result.data
      snapshots.set(snapshot.repository.full_name, snapshot)
    }
  })
  await page.clock.setFixedTime(new Date('2026-11-12T12:00:00+08:00'))
  await page.goto(`http://127.0.0.1:${vite.httpServer.address().port}`)
  await page.getByRole('button', { name: '连接 Gitea 仓库' }).click()
  const dialog = page.getByRole('dialog', { name: '连接 Gitea', exact: true })
  await dialog.locator('input').nth(0).fill(`http://127.0.0.1:${mock.address().port}`)
  await dialog.locator('input').nth(1).fill(user.login)
  await dialog.locator('input[type=password]').fill('fixture-only-password')
  await dialog.getByRole('button', { name: '测试连接', exact: true }).click()
  await dialog.getByText(/连接成功/).waitFor()
  await dialog.locator('.el-select').click()
  for (const repo of repoNames) await page.getByRole('option', { name: repo, exact: true }).click()
  await dialog.getByRole('button', { name: '保存并连接', exact: true }).click()
  await page.locator('.tree-node.issue').first().waitFor(); await settled()
  await compare('未关闭，多仓库分页与虚拟滚动', 'open')
  assert.ok(calls.filter(call => !call.oracle && call.state === 'open').every(call => !call.since && !call.before))
  await chooseState('all'); const baseline = await compare('全部，默认最近一个月及日期边界', 'all')
  assert.ok(baseline.some(row => row.key.endsWith('#9000')) && baseline.some(row => row.key.endsWith('#9001')))
  assert.ok(!baseline.some(row => row.key.endsWith('#9002') || row.key.endsWith('#9003')))
  await chooseState('closed'); await compare('已关闭，默认最近一个月', 'closed')
  await page.locator('.issue-date-range input').first().click()
  await page.getByRole('button', { name: '最近6个月', exact: true }).click(); await settled()
  const sixMonths = { since: '2026-05-11T16:00:00.000Z', before: defaultRange.before }
  await compare('已关闭，扩大为最近六个月', 'closed', sixMonths)
  await chooseState('all'); await compare('全部，沿用最近六个月', 'all', sixMonths)
  await page.locator('.issue-date-range input').first().fill('2024-01-01')
  await page.locator('.issue-date-range input').last().fill('2024-01-31')
  await page.locator('.issue-date-range input').last().press('Enter'); await settled()
  await compare('全部，自定义空范围', 'all', { since: '2023-12-31T16:00:00.000Z', before: '2024-01-31T15:59:59.999Z' })
  await chooseState('open'); await compare('返回未关闭，取消时间限制', 'open')
  delayState = 'closed'
  await page.locator('.state-select').click(); await page.getByRole('option', { name: '已关闭', exact: true }).click()
  await chooseState('all'); delayState = ''
  await page.locator('.issue-date-range input').first().click(); await page.getByRole('button', { name: '最近1个月', exact: true }).click(); await settled()
  await compare('快速切换，迟到响应不覆盖最终状态', 'all')
  failPage = true
  await chooseState('closed')
  await page.getByRole('alert').filter({ hasText: '刷新失败' }).waitFor()
  assert.equal((await page.locator('.state-select').innerText()).trim(), '全部状态')
  assert.deepEqual(await collectRows(), baseline, '第二仓库分页失败后应保留整组旧数据')
  reports.push({ scenario: '第二仓库分页失败，保留完整旧快照并回退状态', passed: true })
  await chooseState('closed'); await compare('分页失败后重试恢复', 'closed')
  const changed = issuesByRepo[repoNames[1]].find(issue => issue.state === 'open' && !issue.pull_request && issue.updated_at === '2026-11-01T00:00:00Z')
  changed.state = 'closed'; changed.title += ' 已由服务端更新'
  await page.getByRole('button', { name: '刷新', exact: true }).click(); await settled()
  await compare('手动刷新读取服务端最新状态', 'closed')
  assert.equal(writes, 0, '验证过程中不得写入 Gitea')
  assert.deepEqual(rendererErrors, [])
  await mkdir('test-results', { recursive: true })
  await writeFile(resolve('test-results/list-consistency.json'), JSON.stringify({ passed: true, serverPageCap: 50, applicationPageSize: 100, independentOraclePageSize: 37, comparedFields: ['repository', 'number', 'title', 'state'], reports, writes, rendererErrors }, null, 2))
  console.log(JSON.stringify({ passed: true, reports, writes, rendererErrors }, null, 2))
} catch (error) {
  await mkdir('test-results', { recursive: true })
  await page?.screenshot({ path: resolve('test-results/list-consistency-failure.png') }).catch(() => {})
  throw error
} finally { await browser?.close(); await vite?.close(); await new Promise(resolve => mock.close(resolve)) }
