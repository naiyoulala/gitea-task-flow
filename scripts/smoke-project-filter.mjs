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
    let titleLookups = 0
    page.on('pageerror', error => errors.push(error.message))
    const snapshots = Object.fromEntries(repositories.map(repository => [repository.full_name, { repository, projects, assignees: [user], labels: [],
      milestones: Array.from({ length: 32 }, (_, index) => ({ id: index + 1, title: `${repository.name} 阶段 ${index + 1}`, state: 'open' })),
      issues: Array.from({ length: size }, (_, index) => ({ id: index + 1, number: index + 1, title: `${repository.name} 工作 ${index + 1}`, body: '正文', project_id: [0, 2, 1, 99][index % 4], milestone: null, state: 'open', assignees: [user], labels: [], user, comments: 0, created_at: '2026-11-13T00:00:00Z', updated_at: '2026-11-13T00:00:00Z', due_date: null, html_url: `https://example.test/${repository.full_name}/issues/${index + 1}` })) }]))
    // Alpha returns the 28.4 issue shape, including a project shared with another group.
    for (const issue of snapshots['test/alpha'].issues) {
      const id = issue.project_id
      delete issue.project_id
      issue.projects = id === 2 ? projects.slice(0, 2) : id ? [projects.find(p => p.id === id) || { id, title: '未知项目 #99' }] : null
    }
    await page.context().route('**/__taskflow', async route => {
      const { method, args } = route.request().postDataJSON()
      let data
      if (method === 'config') data = config
      else if (method === 'connect') data = { config, user, repositories }
      else if (method === 'selectRepository') data = { context: { generation: 1, repo: args[0] }, snapshot: snapshots[args[0]] }
      else if (method === 'refresh') data = snapshots[args[0].repo]
      else if (method === 'issueWindowMetadata') { const { issues, ...metadata } = snapshots[args[0].repo]; data = metadata }
      else if (method === 'issuePreview' && args[0].repo === 'test/beta' && args[1] === 841) {
        titleLookups++
        data = { title: '已关闭的示例工作', body: '', html_url: 'https://example.test/test/beta/issues/841' }
      } else if (method === 'detail') data = { issue: snapshots[args[0].repo].issues.find(issue => issue.number === args[1]), comments: [], changes: [] }
      else throw new Error(`Unexpected method: ${method}`)
      await route.fulfill({ json: { ok: true, data } })
    })
    await page.goto(previewUrl)
    await page.locator('.tree-node.issue').first().waitFor()
    if (size === 4) {
      const settings = page.getByRole('button', { name: '连接设置', exact: true })
      const selectMotion = async name => {
        await page.locator('.display-settings .el-select').filter({ has: page.locator('#app-motion') }).click()
        await page.getByRole('option', { name, exact: true }).click()
      }
      const checkMotion = enabled => page.waitForFunction(expected => {
        const button = document.querySelector('.display-settings .el-button')
        return button && (getComputedStyle(button).transitionDuration !== '0s') === expected
      }, enabled, { timeout: 3000 })
      await settings.click()
      await page.locator('.display-settings').getByText('跟随系统', { exact: true }).waitFor()
      const focusSwitch = page.getByRole('switch', { name: '专注倒计时', exact: true })
      const toggleFocus = () => page.locator('.display-settings .el-switch').filter({ has: focusSwitch }).click()
      assert.equal(await focusSwitch.isChecked(), true)
      await toggleFocus()
      await page.locator('.focus-controls').waitFor({ state: 'detached' })
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await checkMotion(false)
      await selectMotion('打开')
      await checkMotion(true)
      await page.emulateMedia({ reducedMotion: 'no-preference' })
      await selectMotion('关闭')
      await checkMotion(false)
      await page.reload()
      await settings.click()
      assert.equal(await focusSwitch.isChecked(), false)
      await toggleFocus()
      await page.locator('.focus-controls').waitFor()
      await checkMotion(false)
      await selectMotion('跟随系统')
      await checkMotion(true)
      await page.getByRole('button', { name: '完成', exact: true }).click()
    }
    assert.equal(await page.locator('.detail-tabs').count(), 0)
    const locate = page.getByRole('button', { name: '定位当前工作', exact: true })
    const expand = page.getByRole('button', { name: '一键展开', exact: true })
    const collapse = page.getByRole('button', { name: '一键折叠', exact: true })
    assert.ok(await locate.isDisabled())
    assert.equal(await expand.evaluate(el => el.nextElementSibling?.getAttribute('aria-label')), '定位当前工作')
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
    // The same selections expand and collapse as the available width changes.
    await wrapper.evaluate(el => { el.style.width = '420px' })
    await wrapper.click()
    for (const name of expected.slice(0, 3)) await page.getByRole('option', { name, exact: true }).click()
    await page.keyboard.press('Escape')
    const tagLabels = wrapper.locator('.el-select__selection .el-tag')
    assert.deepEqual(await tagLabels.allTextContents(), expected.slice(0, 3))
    await wrapper.evaluate(el => { el.style.width = '180px' })
    await wrapper.locator('.el-select__collapse-item').getByText('+ 2', { exact: true }).waitFor()
    await wrapper.evaluate(el => { el.style.width = '420px' })
    await wrapper.locator('.el-select__collapse-item').waitFor({ state: 'hidden' })
    assert.deepEqual(await tagLabels.allTextContents(), expected.slice(0, 3))
    await wrapper.evaluate(el => { el.style.removeProperty('width') })
    const select = async name => {
      await wrapper.hover()
      if (await wrapper.locator('.el-select__clear').isVisible()) await wrapper.locator('.el-select__clear').click()
      await wrapper.click(); await page.getByRole('option', { name, exact: true }).click(); await page.keyboard.press('Escape')
    }
    if (size === 4) {
      // Few issues, but the repository milestones under each project require a virtual tree.
      await wrapper.hover()
      await wrapper.locator('.el-select__clear').click()
      await page.getByRole('button', { name: '显示空项目和空里程碑' }).click()
      await page.locator('.tree-scroll.virtualized .tree-node.milestone').first().waitFor()
      for (const repo of repositories) {
        await select(repo.name + '-空项目')
        const groups = page.locator('.tree-scroll:not(.virtualized) .tree-node.milestone')
        await groups.first().waitFor()
        assert.equal(await groups.count(), 32)
        assert.ok(await groups.evaluateAll((nodes, name) => nodes.every(node => node.title.startsWith(name + ' 阶段 ')), repo.name))
      }
      await page.getByRole('button', { name: '清除所有筛选' }).click()
      await page.locator('.tree-node.issue').first().waitFor()
    }
    await select('alpha-同名项目')
    await page.locator('.tree-node.issue').first().click()
    const editProjects = page.getByRole('button', { name: '编辑所属项目' })
    await editProjects.getByText('同名项目、另一个项目', { exact: true }).waitFor()
    // The mock rejects any save. Re-selecting the same projects in reverse order must be a no-op.
    await editProjects.click()
    const actions = page.locator('.metadata-actions')
    await actions.getByRole('button', { name: '清空' }).click()
    for (const name of ['另一个项目', '同名项目']) await page.getByRole('option', { name, exact: true }).click()
    await actions.getByRole('button', { name: '完成' }).click()
    await editProjects.getByText('同名项目、另一个项目', { exact: true }).waitFor()
    await page.locator('.comment-editor .ProseMirror').fill('保留这份评论草稿')
    await collapse.click()
    await page.locator('.tree-node.issue').first().waitFor({ state: 'hidden' })
    await locate.click()
    await page.locator('.is-current:focus .tree-node.issue[data-repo="test/alpha"]').waitFor({ timeout: 5000 })
    assert.equal(await page.locator('.tree-node.milestone:visible').count(), 1)
    await expand.click()
    await select('beta-同名项目')
    await locate.click()
    await page.getByText('当前工作不在目录中，请检查筛选条件。', { exact: true }).waitFor()
    assert.equal(await page.locator('.is-current .tree-node.issue[data-repo="test/beta"]').count(), 0)
    assert.equal(await page.locator('.comment-editor .ProseMirror').textContent(), '保留这份评论草稿')
    await page.getByText('此工作内容不符合当前筛选条件，已从左侧目录隐藏。', { exact: true }).waitFor()
    await page.evaluate(() => document.documentElement.classList.add('dark'))
    assert.equal(await page.locator('.filtered-issue-notice').evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(33, 59, 90)')
    assert.equal(await page.locator('.filtered-issue-notice .el-alert__title').evaluate(el => getComputedStyle(el).color), 'rgb(146, 161, 184)')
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
    const projectPath = 'mcp: gitea-task-flow -> 项目: 同名项目'
    const milestonePath = projectPath + ' -> 里程碑: 未分配里程碑'
    for (const [kind, expectedText] of [
      ['project', projectPath],
      ['milestone', milestonePath],
      ['issue', `${milestonePath} -> 工单: #${targetNumber} beta 工作 ${targetNumber}`]
    ]) {
      const row = page.locator(`.tree-node.${kind}[data-repo="test/beta"]`).first()
      await row.click({ button: 'right' })
      await page.getByRole('menuitem', { name: '复制MCP信息', exact: true }).click()
      assert.equal(await page.evaluate(() => window.copiedIssueUrl), expectedText)
    }
    const treeMcpText = await page.evaluate(() => window.copiedIssueUrl)
    const detailCopy = page.getByRole('button', { name: '复制MCP信息', exact: true })
    await detailCopy.click()
    const detailNumber = await page.locator('.detail-panel .issue-id').innerText()
    assert.equal(await page.evaluate(() => window.copiedIssueUrl), `${milestonePath} -> 工单: ${detailNumber.match(/#\d+/)[0]} ${heading}`)
    assert.equal(await page.locator('.detail-panel h2').innerText(), heading)
    assert.equal(await page.locator('.comment-editor .ProseMirror').innerText(), '保留这份评论草稿')
    await target.click({ button: 'right' })
    const openTarget = page.getByRole('menuitem', { name: '新标签页打开', exact: true })
    await openTarget.click()
    await page.getByRole('heading', { name: `beta 工作 ${targetNumber}`, exact: true }).waitFor()
    // A separate tab can belong to another repository with the same issue number.
    await collapse.click()
    await target.waitFor({ state: 'hidden' })
    await locate.click()
    const located = page.locator(`.is-current:focus .tree-node.issue[data-repo="test/beta"][data-issue-number="${targetNumber}"]`)
    const checkHighlight = async () => {
      await located.waitFor({ timeout: 5000 })
      assert.ok(await located.evaluate(el => el.closest('.el-tree-node__content').getAnimations()
        .some(animation => animation.id === 'locate-current-issue' && animation.playState === 'running')))
    }
    await checkHighlight()
    if (size === 160) {
      await page.keyboard.press('End')
      await located.waitFor({ state: 'hidden' })
    }
    await locate.click()
    await checkHighlight()
    await located.evaluate(el => el.closest('.el-tree-node__content').getAnimations().find(a => a.id === 'locate-current-issue').finished)
    assert.ok(await located.isVisible())
    assert.equal(await page.getByRole('tab', { selected: true }).innerText(), `#${targetNumber} beta 工作 ${targetNumber}`)
    await expand.click()
    await detailCopy.click()
    assert.equal(await page.evaluate(() => window.copiedIssueUrl), treeMcpText)
    await target.click({ button: 'right' })
    await openTarget.click()
    assert.equal(await page.getByRole('tab').count(), 2)
    assert.equal(page.context().pages().length, 1)
    await page.getByRole('button', { name: /^关闭标签/ }).click()
    await page.getByRole('heading', { name: heading, exact: true }).waitFor()
    assert.equal(await page.locator('.detail-tabs').count(), 0)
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
      await page.keyboard.press('ArrowDown')
      assert.equal(await menu.getByRole('menuitem', { name: '复制MCP信息', exact: true }).evaluate(node => node === document.activeElement), true)
      await page.keyboard.press('ArrowUp')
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
    if (size === 4) {
      await page.setViewportSize({ width: 1000, height: 871 })
      for (const row of await page.locator('.tree-node.issue').all()) {
        const title = await row.getAttribute('title')
        await row.scrollIntoViewIfNeeded()
        await row.click({ button: 'right' })
        await openTarget.click()
        await page.getByRole('heading', { name: title, exact: true }).waitFor()
      }
      const bar = page.getByRole('tablist', { name: '工作内容标签' })
      const buttons = bar.getByRole('tab')
      assert.equal(await buttons.count(), 9)
      const inactive = bar.locator('[role=tab][aria-selected=false]').first()
      await page.evaluate(() => document.documentElement.classList.remove('dark'))
      assert.equal(await inactive.evaluate(el => getComputedStyle(el).color), 'rgb(83, 100, 123)')
      await inactive.hover()
      assert.equal(await inactive.evaluate(el => getComputedStyle(el).color), 'rgb(83, 100, 123)')
      await page.evaluate(() => document.documentElement.classList.add('dark'))
      const layout = await bar.evaluate(element => ({
        rows: new Set([...element.children].map(tab => tab.offsetTop)).size,
        fits: element.scrollWidth === element.clientWidth && element.scrollHeight === element.clientHeight
      }))
      assert.ok(layout.rows > 1 && layout.fits, JSON.stringify(layout))
      const preview = bar.getByRole('tab', { name: '预览', exact: true })
      await preview.locator('[aria-hidden="true"] svg').waitFor()
      const originalOrder = await buttons.allInnerTexts()
      const sourceTab = buttons.nth(1), lastTab = buttons.last()
      const titleBeforeDrag = await page.locator('.detail-scroll h2').innerText()
      const draft = page.locator('.comment-editor .ProseMirror')
      await draft.fill('拖拽时保留的草稿')
      assert.ok((await lastTab.boundingBox()).y > (await sourceTab.boundingBox()).y)
      await sourceTab.dragTo(lastTab)
      const reordered = [originalOrder[0], ...originalOrder.slice(2), originalOrder[1]]
      assert.deepEqual(await buttons.allInnerTexts(), reordered)
      assert.equal(await bar.locator('[aria-selected=true]').innerText(), originalOrder.at(-1))
      assert.equal(await page.locator('.detail-scroll h2').innerText(), titleBeforeDrag)
      assert.equal(await draft.innerText(), '拖拽时保留的草稿')
      await draft.fill('')
      await page.reload()
      await bar.getByRole('tab', { name: originalOrder[1], exact: true }).waitFor()
      assert.deepEqual(await buttons.allInnerTexts(), reordered)
      await preview.click()
      await buttons.last().click()
      await page.locator('.detail-tab.selected .tab-close').click()
      assert.equal(await buttons.count(), 8)
      await page.locator('.detail-scroll h2').waitFor()
      await page.locator('.detail-panel > .el-loading-mask:visible').first().waitFor({ state: 'hidden' })
      await page.screenshot({ path: resolve('test-results/detail-tabs-wrapped.png'), animations: 'disabled' })
      const pinnedTitle = await buttons.nth(2).innerText()
      await buttons.nth(2).click({ button: 'right' })
      await page.getByRole('menuitem', { name: '固定', exact: true }).click()
      await page.getByRole('menuitem', { name: '关闭所有标签页', exact: true }).waitFor({ state: 'hidden' })
      assert.equal(await buttons.nth(1).innerText(), pinnedTitle)
      await page.locator('.comment-editor .ProseMirror').fill('批量关闭前保护草稿')
      await buttons.last().click({ button: 'right' })
      await page.getByRole('menuitem', { name: '关闭所有标签页', exact: true }).click()
      await page.locator('.el-message-box__headerbtn').click()
      assert.equal(await buttons.count(), 8)
      await buttons.last().click({ button: 'right' })
      await page.getByRole('menuitem', { name: '关闭所有标签页', exact: true }).click()
      await page.getByRole('button', { name: '放弃评论', exact: true }).click()
      await page.waitForFunction(() => document.querySelectorAll('.detail-tabs [role=tab]').length === 2)
      assert.equal(await bar.locator('.tab-close').count(), 0)
      await buttons.nth(1).click({ button: 'right' })
      await page.getByRole('menuitem', { name: '取消固定', exact: true }).click()
      assert.equal(await bar.locator('.tab-close').count(), 1)
      await page.setViewportSize({ width: 1210, height: 871 })
    }
    await select('beta-未知项目 #99')
    snapshots['test/beta'].issues = snapshots['test/beta'].issues.filter(issue => issue.project_id !== 99)
    await page.getByRole('button', { name: '刷新', exact: true }).click()
    await page.waitForFunction(() => !document.querySelector('.tree-panel .el-loading-mask') && !document.querySelector('.tree-project-filter .el-select__selected-item:not(.is-transparent)')?.textContent.includes('未知项目'))
    await wrapper.click()
    await page.getByRole('option', { name: expected[0], exact: true }).waitFor()
    assert.deepEqual(await options.allTextContents(), expected.filter(title => title !== 'beta-未知项目 #99'))
    if (size === 4) {
      await page.evaluate(({ baseUrl, id }) => {
        const key = 'gitea-task-flow.detail-tabs.' + JSON.stringify([baseUrl, id])
        const saved = JSON.parse(localStorage.getItem(key))
        saved.independent.push({ repo: 'test/beta', number: 841 })
        localStorage.setItem(key, JSON.stringify(saved))
      }, { baseUrl: config.baseUrl, id: user.id })
      const closedTab = page.getByRole('tab', { name: '#841 已关闭的示例工作', exact: true })
      await page.reload()
      await closedTab.waitFor()
      assert.equal(await closedTab.getAttribute('aria-selected'), 'false')
      await page.reload()
      await closedTab.waitFor()
      assert.equal(titleLookups, 1)
    }
    await page.close()
  }
  assert.deepEqual(errors, [])
  console.log('Project filter passed: global order, duplicate IDs/names, both trees, drafts, selection/refresh, creation repository, search, themes, removed projects.')
} finally { await browser?.close(); await vite?.close() }
