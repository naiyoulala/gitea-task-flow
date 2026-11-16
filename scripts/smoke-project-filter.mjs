import { createServer } from 'vite'
import { chromium } from 'playwright'
import { mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'

// Entire bridge is mocked; no real accounts, credentials or Gitea writes.
const user = { id: 1, login: 'project-test', full_name: '项目筛选测试' }
const repositories = ['alpha', 'beta'].map((name, index) => ({ id: index + 1, name, full_name: `test/${name}`, owner: user, has_issues: true, archived: false }))
const projects = [{ id: 2, title: '同名项目' }, { id: 1, title: '另一个项目' }, { id: 3, title: '空项目' }].map(project => ({ ...project, description: '', is_closed: false }))
const config = { baseUrl: 'https://example.test', username: user.login, repository: 'test/alpha', selectedRepositories: repositories.map(repo => repo.full_name), hasPassword: true, remember: false }
const expected = repositories.flatMap(repo => ['同名项目', '另一个项目', '未知项目 #99', '未分配项目'].map(title => `${repo.name}-${title}`))
let vite, browser
const errors = []
try {
  await mkdir('test-results', { recursive: true })
  let previewUrl = 'http://127.0.0.1:51173'
  if (!process.argv.includes('--local-preview')) {
    vite = await createServer({ configFile: resolve('vite.web.config.ts'), server: { port: 0, open: false }, logLevel: 'error' })
    await vite.listen()
    previewUrl = `http://127.0.0.1:${vite.httpServer.address().port}`
  }
  browser = await chromium.launch({ channel: 'msedge', headless: true })
  for (const size of [4, 160]) {
    const page = await browser.newPage({ viewport: { width: 1210, height: 871 } })
    page.on('pageerror', error => errors.push(error.message))
    const snapshots = Object.fromEntries(repositories.map(repository => [repository.full_name, { repository, projects, milestones: [], assignees: [user], labels: [],
      issues: Array.from({ length: size }, (_, index) => ({ id: index + 1, number: index + 1, title: `${repository.name} 工作 ${index + 1}`, body: '正文', project_id: [0, 2, 1, 99][index % 4], milestone: null, state: 'open', assignees: [user], labels: [], user, comments: 0, created_at: '2026-11-13T00:00:00Z', updated_at: '2026-11-13T00:00:00Z', due_date: null, html_url: `https://example.test/${repository.full_name}/issues/${index + 1}` })) }]))
    await page.context().route('**/__taskflow', async route => {
      const { method, args } = route.request().postDataJSON()
      let data
      if (method === 'config') data = config
      else if (method === 'connect') data = { config, user, repositories }
      else if (method === 'selectRepository') data = { context: { generation: 1, repo: args[0] }, snapshot: snapshots[args[0]] }
      else if (method === 'refresh') data = snapshots[args[0].repo]
      else if (method === 'issueWindowMetadata') { const { issues, ...metadata } = snapshots[args[0].repo]; data = metadata }
      else if (method === 'detail') data = { issue: snapshots[args[0].repo].issues.find(issue => issue.number === args[1]), comments: [], changes: [] }
      else throw new Error(`Unexpected method: ${method}`)
      await route.fulfill({ json: { ok: true, data } })
    })
    await page.goto(previewUrl)
    await page.locator('.tree-node.issue').first().waitFor()
    const picker = page.getByRole('combobox', { name: '筛选项目', exact: true })
    const wrapper = page.locator('.tree-project-filter .el-select')
    const options = page.locator('.el-select-dropdown:visible .el-select-dropdown__item:visible')
    const checkOptions = async () => {
      await wrapper.click()
      await page.getByRole('option', { name: expected[0], exact: true }).waitFor()
      assert.deepEqual(await options.allTextContents(), expected)
      await page.keyboard.press('Escape')
    }
    await checkOptions()
    const select = async name => {
      await wrapper.hover()
      if (await wrapper.locator('.el-select__clear').isVisible()) await wrapper.locator('.el-select__clear').click()
      await wrapper.click(); await page.getByRole('option', { name, exact: true }).click(); await page.keyboard.press('Escape')
    }
    await select('alpha-同名项目')
    await page.locator('.tree-node.issue').first().click()
    await page.locator('.comment-editor .ProseMirror').fill('保留这份评论草稿')
    await select('beta-同名项目')
    assert.equal(await page.locator('.comment-editor .ProseMirror').textContent(), '保留这份评论草稿')
    await page.getByText('此工作内容不符合当前筛选条件，已从左侧目录隐藏。', { exact: true }).waitFor()
    const rows = await page.locator('.tree-node.issue').evaluateAll(elements => elements.map(element => element.dataset.repo))
    assert.ok(rows.length > 0 && rows.every(repo => repo === 'test/beta'))
    // Copy the clicked repository's issue without changing the detail or its unsaved draft.
    await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: async text => { if (window.rejectCopy) throw new Error('Clipboard denied'); window.copiedIssueUrl = text }
    } }))
    const target = page.locator('.tree-node.issue').first()
    const targetNumber = Number(await target.getAttribute('data-issue-number'))
    const targetUrl = `https://example.test/test/beta/issues/${targetNumber}`
    const heading = await page.locator('.detail-panel h2').innerText()
    await target.click({ button: 'right' })
    const opened = page.context().waitForEvent('page')
    await page.getByRole('menuitem', { name: '独立窗口打开', exact: true }).click()
    const child = await opened
    await child.getByRole('heading', { name: `beta 工作 ${targetNumber}`, exact: true }).waitFor()
    assert.equal(await child.locator('.tree-panel').count(), 0)
    assert.equal(await child.evaluate(() => window.opener === null), true)
    await child.reload()
    await child.getByRole('heading', { name: `beta 工作 ${targetNumber}`, exact: true }).waitFor()
    await child.close()
    assert.equal(await page.locator('.detail-panel h2').innerText(), heading)
    assert.equal(await page.locator('.comment-editor .ProseMirror').textContent(), '保留这份评论草稿')
    for (const zoom of [50, 150]) {
      await page.evaluate(async zoom => { const { useZoom } = await import('/src/zoom.ts'); await useZoom().setZoom(zoom) }, zoom)
      await target.evaluate(node => node.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 1208, clientY: 869, button: 2 })))
      const menu = page.getByRole('menu', { name: '目录操作', exact: true })
      await menu.waitFor()
      await page.waitForFunction(() => {
        const menu = document.querySelector('.tree-context-menu')
        const rect = menu?.getBoundingClientRect()
        return rect && rect.bottom <= innerHeight && rect.right <= innerWidth
      }, undefined, { timeout: 5000 })
      const bounds = await menu.boundingBox()
      assert.ok(bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= 1210 && bounds.y + bounds.height <= 871, JSON.stringify({ zoom, bounds }))
      assert.equal(await menu.getByRole('menuitem').first().innerText(), '复制Gitea链接地址')
      await page.keyboard.press('ArrowDown')
      assert.equal(await page.getByRole('menuitem', { name: '复制Gitea链接地址', exact: true }).evaluate(node => node === document.activeElement), true)
      await page.keyboard.press('Enter')
      await menu.waitFor({ state: 'hidden' })
      assert.equal(await page.evaluate(() => window.copiedIssueUrl), targetUrl)
    }
    await page.evaluate(async () => { const { useZoom } = await import('/src/zoom.ts'); await useZoom().setZoom(100) })
    assert.equal(await page.locator('.detail-panel h2').innerText(), heading)
    assert.equal(await page.locator('.comment-editor .ProseMirror').textContent(), '保留这份评论草稿')
    await page.evaluate(() => { window.rejectCopy = true })
    await target.click({ button: 'right' })
    await page.getByRole('menuitem', { name: '复制Gitea链接地址', exact: true }).click()
    await page.getByText('复制失败，请检查剪贴板权限后重试。', { exact: true }).waitFor()
    await page.evaluate(() => { window.rejectCopy = false })
    await target.click({ button: 'right' })
    await page.screenshot({ path: resolve(`test-results/tree-copy-menu-${size}.png`), animations: 'disabled' })
    await page.getByRole('menuitem', { name: '复制Gitea链接地址', exact: true }).click()
    await page.locator('.tree-node.milestone').first().click({ button: 'right' })
    assert.equal(await page.getByRole('menuitem', { name: '复制Gitea链接地址', exact: true }).count(), 0)
    await page.keyboard.press('Escape')
    await page.locator('.comment-editor .ProseMirror').press('ControlOrMeta+a')
    await page.keyboard.press('Backspace')
    await page.locator('.tree-node.issue').first().click()
    await page.getByRole('heading', { name: /beta 工作/ }).waitFor()
    assert.ok((await wrapper.innerText()).includes('beta-同名项目'))
    await checkOptions()
    await page.getByRole('button', { name: '刷新', exact: true }).click()
    await page.waitForFunction(() => !document.querySelector('.tree-panel .el-loading-mask'))
    assert.ok((await wrapper.innerText()).includes('beta-同名项目'))
    // Selecting another repository root must not replace the global picker or lose its selection.
    await page.locator('.tree-node.repository[data-repo="test/alpha"]').click()
    assert.ok((await wrapper.innerText()).includes('beta-同名项目'))
    await page.getByRole('button', { name: '新建工作内容', exact: true }).first().click()
    const editor = page.getByRole('dialog', { name: '新建工作内容', exact: true })
    await editor.waitFor()
    assert.ok((await page.locator('.tree-project-filter').innerText()).includes('test/beta'))
    assert.ok((await editor.innerText()).includes('同名项目'))
    await editor.getByRole('button', { name: '取消', exact: true }).click()
    await editor.waitFor({ state: 'hidden' })
    for (const dark of [false, true]) {
      await page.evaluate(dark => document.documentElement.classList.toggle('dark', dark), dark)
      await wrapper.click(); await picker.fill('beta-tmxm')
      await page.getByRole('option', { name: 'beta-同名项目', exact: true }).waitFor()
      assert.deepEqual(await options.allTextContents(), ['beta-同名项目'])
      await picker.fill('')
      await page.screenshot({ path: resolve(`test-results/project-filter-${size}-${dark ? 'dark' : 'light'}.png`), animations: 'disabled' })
      await page.keyboard.press('Escape')
    }
    await wrapper.hover(); await wrapper.locator('.el-select__clear').click()
    await checkOptions()
    await select('beta-未知项目 #99')
    snapshots['test/beta'].issues = snapshots['test/beta'].issues.filter(issue => issue.project_id !== 99)
    await page.getByRole('button', { name: '刷新', exact: true }).click()
    await page.waitForFunction(() => !document.querySelector('.tree-panel .el-loading-mask') && !document.querySelector('.tree-project-filter .el-select__selected-item:not(.is-transparent)')?.textContent.includes('未知项目'))
    await wrapper.click()
    await page.getByRole('option', { name: expected[0], exact: true }).waitFor()
    assert.deepEqual(await options.allTextContents(), expected.filter(title => title !== 'beta-未知项目 #99'))
    await page.close()
  }
  assert.deepEqual(errors, [])
  console.log('Project filter passed: global order, duplicate IDs/names, both trees, drafts, selection/refresh, creation repository, search, themes, removed projects.')
} finally { await browser?.close(); await vite?.close() }
