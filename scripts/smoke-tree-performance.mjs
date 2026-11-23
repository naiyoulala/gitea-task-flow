import { createServer } from 'vite'
import { chromium } from 'playwright'
import { resolve } from 'node:path'
import { mkdir, writeFile } from 'node:fs/promises'
import assert from 'node:assert/strict'

const user = { id: 1, login: 'performance', full_name: '性能测试用户' }
const repository = { id: 1, full_name: 'test/performance', name: 'performance', owner: user, archived: false, has_issues: true }
const config = { baseUrl: 'https://example.test', username: user.login, remember: false, hasPassword: true, repository: repository.full_name }
const projects = Array.from({ length: 10 }, (_, i) => ({ id: i + 1, title: `测试项目 ${i + 1}`, description: '', is_closed: false }))
const milestones = Array.from({ length: 10 }, (_, i) => ({ id: i + 1, title: `测试里程碑 ${i + 1}`, description: '', state: 'open', due_on: null }))
const results = [], errors = []
let vite, browser
try {
  vite = await createServer({ configFile: resolve('vite.web.config.ts'), server: { port: 0, open: false }, logLevel: 'error' })
  await vite.listen()
  browser = await chromium.launch({ channel: 'msedge', headless: true })
  for (const size of [74, 2000]) {
    const page = await browser.newPage({ viewport: { width: 1651, height: 871 } })
    page.on('pageerror', error => errors.push(error.message))
    const issues = Array.from({ length: size }, (_, i) => ({ id: i + 1, number: i + 1, title: `性能工作 ${i + 1}`, body: '模拟工作说明', state: 'open', project_id: i % 10 + 1, milestone: milestones[Math.floor(i / 10) % 10], assignees: [user], labels: [], user, created_at: '2026-11-01T00:00:00Z', updated_at: '2026-11-12T00:00:00Z', due_date: null, html_url: `https://example.test/test/performance/issues/${i + 1}`, comments: 0 }))
    const snapshot = { repository, projects, milestones, issues, assignees: [user], labels: [] }
    await page.route('**/__taskflow', async route => {
      const { method, args } = route.request().postDataJSON()
      let data
      if (method === 'config') data = config
      else if (method === 'connect') data = { user, repositories: [repository], config }
      else if (method === 'selectRepository') {
        await page.evaluate(() => { window.snapshotStart = performance.now() })
        data = { context: { generation: 1, repo: repository.full_name }, snapshot }
      } else if (method === 'refresh') data = snapshot
      else if (method === 'issueChanges') data = { revision: 0, items: {} }
      else if (method === 'saveIssue') {
        const target = issues.find(issue => issue.number === args[2].number)
        Object.assign(target, { title: args[1].title, body: args[1].body }); data = target
      } else if (method === 'detail') data = { issue: issues.find(issue => issue.number === args[1]), comments: [], changes: [] }
      await route.fulfill({ json: { ok: true, data } })
    })
    await page.goto(`http://127.0.0.1:${vite.httpServer.address().port}`)
    await page.waitForFunction(size => document.querySelector('.panel-heading')?.textContent.includes(`${size} 项工作内容`) && document.querySelector('.tree-node.issue'), size)
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    const measurement = await page.evaluate(() => ({ renderMs: Math.round(performance.now() - window.snapshotStart), issueRows: document.querySelectorAll('.tree-node.issue').length, domNodes: document.querySelector('.tree-scroll').querySelectorAll('*').length }))
    results.push({ size, ...measurement })
    if (!process.argv.includes('--baseline')) {
      if (size === 2000) assert.ok(measurement.issueRows < 80, `Expected bounded rendered rows, got ${measurement.issueRows}`)
      const rows = page.locator('.tree-scroll .el-tree-node__content')
      const layout = () => rows.evaluateAll(items => items.map(item => {
        const { top, height } = item.getBoundingClientRect()
        return [top, height]
      }))
      const beforeMulti = await layout()
      const multi = page.getByRole('button', { name: '多选模式' })
      await multi.click()
      await page.locator('.tree-node.project input[type=checkbox]').first().check()
      assert.deepEqual(await layout(), beforeMulti)
      if (size === 74) await page.locator('.tree-panel').screenshot({ path: resolve('test-results/tree-multiselect.png') })
      await multi.click()
      assert.deepEqual(await layout(), beforeMulti)
      await page.getByRole('button', { name: '一键折叠', exact: true }).click()
      await page.waitForFunction(() => ![...document.querySelectorAll('.tree-node.issue')].some(el => el.getBoundingClientRect().height > 0))
      await page.getByRole('button', { name: '一键展开', exact: true }).click()
      await page.locator('.search-input input').fill(`性能工作 ${size}`)
      const target = page.locator(`.tree-node.issue[data-issue-number="${size}"]`)
      await target.click()
      await page.getByRole('heading', { name: `性能工作 ${size}`, exact: true }).waitFor()
      await page.locator('.search-input input').fill('')
      await page.getByRole('button', { name: '刷新', exact: true }).click()
      await page.waitForFunction(() => !document.querySelector('.tree-panel .el-loading-mask'))
      if (size === 2000) {
        await page.getByRole('button', { name: '编辑标题', exact: true }).click()
        const editor = page.getByRole('region', { name: `编辑工作内容 #${size}`, exact: true })
        await editor.locator('input').first().fill(`性能工作 ${size} 已编辑`)
        await editor.getByRole('button', { name: '保存', exact: true }).click()
        await editor.waitFor({ state: 'hidden' })
        await target.waitFor({ state: 'visible' })
        await page.waitForFunction(size => document.activeElement?.querySelector(`[data-issue-number="${size}"]`), size)
        await page.keyboard.press('End')
        await page.keyboard.press('Enter')
        const focusedNumber = await page.evaluate(() => Number(document.activeElement.querySelector('[data-issue-number]').dataset.issueNumber))
        await page.getByRole('heading', { name: `性能工作 ${focusedNumber}`, exact: true }).waitFor()
        await page.keyboard.press('Home')
        await page.waitForFunction(() => document.activeElement?.querySelector('.tree-node.project'))
        await page.keyboard.press('ArrowLeft')
        await page.waitForFunction(() => document.activeElement?.getAttribute('aria-expanded') === 'false')
        await page.keyboard.press('ArrowRight')
        await page.waitForFunction(() => document.activeElement?.getAttribute('aria-expanded') === 'true')
        await page.locator('.tree-node.issue').first().click({ button: 'right' })
        await page.getByRole('menu', { name: '目录操作' }).waitFor()
        await page.locator('.el-tree-virtual-list').evaluate(el => { el.scrollTop = 500 })
        await page.getByRole('menu', { name: '目录操作' }).waitFor({ state: 'hidden' })
        await page.setViewportSize({ width: 1080, height: 700 })
        await page.waitForFunction(() => {
          const scroller = document.querySelector('.tree-scroll'), list = document.querySelector('.el-tree-virtual-list')
          return list.getBoundingClientRect().bottom <= scroller.getBoundingClientRect().bottom
        })
        assert.ok(await page.locator('.tree-node.issue').count() < 80)
      }
      await mkdir('test-results', { recursive: true })
      await page.screenshot({ path: resolve(`test-results/tree-performance-${size}.png`), animations: 'disabled' })
      await page.getByRole('separator', { name: '调整工作目录宽度', exact: true }).press('Home')
      for (const dark of [false, true]) {
        await page.evaluate(dark => document.documentElement.classList.toggle('dark', dark), dark)
        for (const name of ['一键折叠', '一键展开']) {
          const button = page.getByRole('button', { name, exact: true })
          assert.equal((await button.innerText()).trim(), '')
          assert.ok((await button.getAttribute('class')).includes('is-circle'))
          assert.equal(await button.locator('svg rect').count(), 1)
          const fits = await button.evaluate(element => {
            const button = element.getBoundingClientRect(), heading = element.closest('.panel-heading').getBoundingClientRect()
            return button.left >= heading.left && button.right <= heading.right && button.bottom <= heading.bottom
          })
          assert.equal(fits, true, `${name} must fit the narrow directory header`)
        }
        await page.screenshot({ path: resolve(`test-results/tree-controls-${size}-${dark ? 'dark' : 'light'}.png`), animations: 'disabled' })
      }
    }
    await page.close()
  }
  assert.deepEqual(errors, [])
  await mkdir('test-results', { recursive: true })
  await writeFile(resolve(`test-results/tree-performance${process.argv.includes('--baseline') ? '-baseline' : ''}.json`), JSON.stringify(results, null, 2))
  console.log(JSON.stringify(results, null, 2))
} finally { await browser?.close(); await vite?.close() }
