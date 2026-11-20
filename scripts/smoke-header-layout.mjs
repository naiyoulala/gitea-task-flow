import { createServer } from 'vite'
import { chromium } from 'playwright'
import { resolve } from 'node:path'
import { mkdir } from 'node:fs/promises'
import assert from 'node:assert/strict'

const user = { id: 1, login: 'layout', full_name: '布局测试' }
const repo = 'test/layout'
const repository = { id: 1, full_name: repo, name: 'layout', owner: user, archived: false, has_issues: true }
const config = { baseUrl: 'https://example.test', username: user.login, repository: repo, hasPassword: true, remember: false }
const snapshot = { repository, projects: [], milestones: [], issues: [], labels: [], assignees: [user] }
let vite, browser
const results = [], errors = []
async function reveal(page, selector) {
  const control = page.locator(selector)
  if (!await control.isVisible()) await page.getByRole('button', { name: '更多筛选', exact: true }).hover()
  await control.waitFor({ state: 'visible' })
  return control
}
try {
  vite = await createServer({ configFile: resolve('vite.web.config.ts'), server: { port: 0, open: false }, logLevel: 'error' })
  await vite.listen()
  browser = await chromium.launch({ channel: 'msedge', headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] })
  const page = await browser.newPage()
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/__taskflow', async route => {
    const { method } = route.request().postDataJSON()
    const data = method === 'config' ? config : method === 'connect' ? { user, repositories: [repository], config } : method === 'selectRepository' ? { context: { generation: 1, repo }, snapshot } : snapshot
    await route.fulfill({ json: { ok: true, data } })
  })
  await page.goto(`http://127.0.0.1:${vite.httpServer.address().port}`)
  await page.locator('.connected-user').waitFor()
  await mkdir('test-results', { recursive: true })
  await page.setViewportSize({ width: 1314, height: 955 })
  const settings = page.getByRole('button', { name: '连接设置', exact: true })
  const tooltip = page.getByRole('tooltip', { name: '连接设置', exact: true })
  for (const zoom of [50, 75, 125, 150, 100]) {
    await page.evaluate(zoom => window.taskflow.setZoom(zoom), zoom)
    await settings.hover()
    await tooltip.waitFor()
    const popup = await tooltip.boundingBox()
    const button = await settings.boundingBox()
    const center = button.x + button.width / 2
    assert.ok(popup.x <= center && center <= popup.x + popup.width, `Tooltip misses settings at ${zoom}%`)
    assert.ok(popup.y >= button.y + button.height, `Tooltip overlaps settings at ${zoom}%`)
    const bounds = await page.evaluate(() => {
      const root = document.documentElement
      return { width: root.clientWidth, height: root.clientHeight, scrollWidth: root.scrollWidth, scrollHeight: root.scrollHeight }
    })
    assert.ok(popup.x >= 0 && popup.x + popup.width <= bounds.width)
    assert.equal(bounds.scrollWidth, bounds.width, JSON.stringify(bounds))
    assert.equal(bounds.scrollHeight, bounds.height, JSON.stringify(bounds))
    await page.mouse.move(0, 200)
    await tooltip.waitFor({ state: 'hidden' })
  }
  const deadline = page.locator('.header-filters [data-filter="onlyMine"] + [data-filter="deadline"] .deadline-select')
  await deadline.waitFor()
  assert.equal((await deadline.boundingBox()).width, (await page.locator('.header-filters .milestone-select').boundingBox()).width)
  await deadline.click()
  await page.getByRole('option', { name: '今天截止', exact: true }).waitFor()
  await page.screenshot({ path: resolve('test-results/deadline-filter.png'), animations: 'disabled' })
  await page.keyboard.press('Escape')
  for (const width of [1651, 1165, 900, 675]) for (const zoom of [1, 1.2]) {
    await page.setViewportSize({ width, height: 871 })
    await page.evaluate(zoom => { document.documentElement.style.zoom = String(zoom); document.documentElement.style.setProperty('--app-viewport-height', `calc(100vh / ${zoom})`) }, zoom)
    for (const state of ['未关闭', '全部状态', '已关闭']) {
      await (await reveal(page, '.state-select')).click()
      await page.getByRole('option', { name: state, exact: true }).click()
      await page.waitForFunction(() => !document.querySelector('.tree-panel .el-loading-mask'))
      const layout = await page.evaluate(() => {
        const header = document.querySelector('.app-header'), filters = document.querySelector('.header-filters')
        const rect = header.getBoundingClientRect()
        const controls = [...filters.children].map(el => el.getBoundingClientRect()).filter(r => r.width > 0 && r.height > 0)
        return { scrollbar: getComputedStyle(filters).scrollbarWidth, height: rect.height, viewportWidth: window.innerWidth, right: rect.right, wrap: getComputedStyle(header).flexWrap, controlCenterSpread: Math.max(...controls.map(r => r.top + r.height / 2)) - Math.min(...controls.map(r => r.top + r.height / 2)), contained: controls.every(r => r.top >= rect.top && r.bottom <= rect.bottom), toolbarRight: document.querySelector('.header-right').getBoundingClientRect().right, nameHidden: getComputedStyle(document.querySelector('.connected-user>span')).display === 'none', dotVisible: document.querySelector('.connected-user .sync-dot').getBoundingClientRect().width > 0, scrolling: filters.scrollWidth > filters.clientWidth }
      })
      assert.equal(layout.wrap, 'nowrap')
      assert.equal(layout.scrolling, false)
      assert.equal(layout.dotVisible, true)
      if (width <= 1165) assert.equal(layout.nameHidden, true)
      if (width === 1651 && zoom === 1) assert.equal(layout.nameHidden, false)
      assert.ok(Math.abs(layout.height - 56 * zoom) < 1)
      assert.ok(layout.controlCenterSpread < 2)
      assert.ok(layout.contained)
      assert.ok(layout.toolbarRight <= width + 1)
      assert.ok(layout.right <= width + 1)
      if (width === 1165 && zoom === 1 && state === '未关闭') assert.equal(layout.scrolling, false)
      // Overflow controls are editable in the hover panel, not clipped or scrolled.
      assert.equal(await page.locator('.header-right').getByRole('button', { name: '刷新', exact: true }).isVisible(), true)
      assert.ok((await page.getByRole('button', { name: '刷新', exact: true }).boundingBox()).x < (await page.getByRole('button', { name: '主题切换', exact: true }).boundingBox()).x)
      await page.getByRole('button', { name: '刷新', exact: true }).click()
      await page.waitForFunction(() => !document.querySelector('.tree-panel .el-loading-mask'))
      if (width === 1165 && zoom === 1) {
        await page.locator('.header-filters').evaluate(el => { el.scrollLeft = 0 })
        await page.screenshot({ path: resolve(`test-results/header-single-line-${state === '未关闭' ? 'open' : state === '全部状态' ? 'all' : 'closed'}.png`), animations: 'disabled' })
      }
      if (width === 675 && zoom === 1 && state === '未关闭') await page.screenshot({ path: resolve('test-results/header-narrow-no-scrollbar.png'), clip: { x: 0, y: 0, width, height: 80 }, animations: 'disabled' })
      results.push({ width, zoom, state, scrolling: layout.scrolling })
    }
  }
  await page.setViewportSize({ width: 675, height: 871 })
  await page.evaluate(() => { document.documentElement.style.zoom = '1'; document.documentElement.style.setProperty('--app-viewport-height', '100vh') })
  await (await reveal(page, '.state-select')).click()
  await page.getByRole('option', { name: '全部状态', exact: true }).click()
  await page.waitForFunction(() => !document.querySelector('.tree-panel .el-loading-mask'))
  const datePicker = await reveal(page, '.issue-date-range')
  await datePicker.locator('input').first().click()
  await page.getByRole('button', { name: '最近2个月', exact: true }).hover()
  await page.waitForTimeout(350)
  assert.equal(await page.locator('.toolbar-overflow-content').isVisible(), true)
  await page.getByRole('button', { name: '最近2个月', exact: true }).click()
  await page.waitForFunction(() => !document.querySelector('.tree-panel .el-loading-mask'))
  const range = await datePicker.locator('input').evaluateAll(inputs => inputs.map(input => input.value))
  await (await reveal(page, '.assignee-select')).click()
  await page.getByRole('option', { name: user.full_name, exact: true }).hover()
  await page.waitForTimeout(350)
  assert.equal(await page.locator('.toolbar-overflow-content').isVisible(), true)
  await page.getByRole('option', { name: user.full_name, exact: true }).click()
  await page.keyboard.press('Escape')
  await (await reveal(page, '.deadline-select')).click()
  await page.getByRole('option', { name: '已逾期', exact: true }).click()
  await (await reveal(page, '.only-mine-filter')).click()
  assert.equal(await page.getByRole('checkbox', { name: '指派给我', exact: true }).isChecked(), true)
  await page.mouse.move(650, 800)
  await page.locator('.toolbar-overflow-content').waitFor({ state: 'hidden' })
  await page.getByRole('button', { name: '更多筛选', exact: true }).hover()
  await page.locator('.toolbar-overflow-content').waitFor({ state: 'visible' })
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.toolbar-overflow-popover')).opacity === '1')
  assert.deepEqual(await page.locator('.toolbar-overflow-content').evaluate(el => [...el.children].sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top).map(item => item.dataset.filter)), ['date', 'milestone', 'label', 'assignee', 'onlyMine', 'deadline'])
  await page.screenshot({ path: resolve('test-results/header-overflow-panel.png'), animations: 'disabled' })
  await page.setViewportSize({ width: 1651, height: 871 })
  await page.getByRole('button', { name: '更多筛选', exact: true }).waitFor({ state: 'hidden' })
  assert.equal(await page.locator('.issue-date-range').count(), 1)
  await page.locator('.header-filters .deadline-select').getByText('已逾期', { exact: true }).waitFor()
  assert.deepEqual(await page.locator('.issue-date-range input').evaluateAll(inputs => inputs.map(input => input.value)), range)
  assert.equal(await page.getByRole('checkbox', { name: '指派给我', exact: true }).isChecked(), true)
  assert.equal(await page.locator('.assignee-select input').isDisabled(), true)
  await page.locator('.only-mine-filter').click()
  await page.screenshot({ path: resolve('test-results/header-overflow-restored.png'), animations: 'disabled' })
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({ passed: results.length, results, errors }, null, 2))
} finally { await browser?.close(); await vite?.close() }
