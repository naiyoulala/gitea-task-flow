import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { chromium } from 'playwright'
import { createServer } from 'vite'

const user = { id: 1, login: 'tester' }
const repositories = ['alpha', 'beta'].map((name, index) => ({
  id: index + 1, name, full_name: 'test/' + name, owner: user, has_issues: true, archived: false
}))
const config = { username: user.login, baseUrl: 'https://example.test', hasPassword: true, remember: false,
  repository: 'test/alpha', selectedRepositories: repositories.map(repo => repo.full_name) }
const projects = [1, 2].map(id => ({ id, title: '项目' + id, description: '', is_closed: false }))
const milestones = [1, 2].map(id => ({ id, title: '阶段' + id, description: '', state: 'open', due_on: null }))
const server = await createServer({ configFile: resolve('vite.web.config.ts'), server: { port: 0, open: false }, logLevel: 'error' })
let browser
try {
  await server.listen()
  browser = await chromium.launch({ channel: 'msedge', headless: true })
  for (const virtual of [false, true]) {
    const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } })
    page.setDefaultTimeout(6000)
    const errors = [], saves = []
    page.on('pageerror', error => errors.push(error.message))
    const snapshots = Object.fromEntries(repositories.map(repository => {
      const issues = [1, 2, 3, 4, 5, 6].map(number => ({
        number, id: number, title: repository.name + ' 工作 ' + number, user, state: 'open', body: number % 2 === 0 ? '本地排序' : '正文', comments: 0,
        due_date: number === 2 ? '2026-11-15' : number === 4 ? '2026-11-20' : null, assets: [],
        milestone: milestones[number === 1 ? 0 : 1], projects: [projects[number === 3 ? 1 : 0]], assignees: [user], labels: [],
        created_at: '2026-11-13T00:00:00Z', updated_at: '2026-11-13T00:00:00Z', html_url: config.baseUrl + '/' + repository.full_name + '/issues/' + number
      }))
      if (virtual && repository.name === 'beta') {
        for (let number = 7; number <= 310; number++) issues.push({ ...issues[2], number, id: number, title: '其他工作 ' + number })
      }
      return [repository.full_name, { repository, projects, milestones, issues, assignees: [user], labels: [] }]
    }))
    let reject = false
    await page.route('**/__taskflow', async route => {
      const { method, args } = route.request().postDataJSON()
      let data
      if (method === 'config') data = config
      else if (method === 'connect') data = { config, user, repositories }
      else if (method === 'selectRepository') data = { context: { repo: args[0], generation: 1 }, snapshot: snapshots[args[0]] }
      else if (method === 'refresh') data = snapshots[args[0].repo]
      else if (method === 'detail') data = { issue: snapshots[args[0].repo].issues.find(i => i.number === args[1]), changes: [], comments: [] }
      else if (method === 'issueChanges') data = { revision: saves.length, items: {} }
      else if (method === 'saveIssue') {
        const [context, input, original] = args
        saves.push([context.repo, original.number, input.project, input.milestone])
        if (reject) return route.fulfill({ json: { ok: false, error: { code: 'CONFLICT', message: '冲突' } } })
        data = snapshots[context.repo].issues.find(i => i.number === original.number)
        data.projects = projects.filter(p => input.project.includes(p.id))
        data.milestone = milestones.find(m => m.id === input.milestone) || null
      } else errors.push(method)
      await route.fulfill({ json: { ok: true, data } })
    })
    await page.goto('http://127.0.0.1:' + server.httpServer.address().port)
    const row = key => page.locator(`[data-key="test/${key}"] > .el-tree-node__content .tree-node`)
    const source = row('alpha:p:1:m:1:i:1')
    const ready = async () => page.locator('.tree-node.issue[draggable=true]').first().waitFor()
    await ready()
    assert.equal(await page.locator('.tree-scroll.virtualized').count(), Number(virtual))
    const item = number => row('alpha:p:1:m:2:i:' + number)
    const order = async (expected, repo = 'alpha') => {
      const selector = `[data-key^="test/${repo}:p:1:m:2:i:"] .tree-node.issue`
      await page.waitForFunction(({ selector, expected }) =>
        Array.from(document.querySelectorAll(selector), el => el.dataset.issueNumber).join() === expected.join(),
      { selector, expected })
    }
    await order([2, 4, 6, 5])
    await item(5).dragTo(item(2), { targetPosition: { x: 30, y: 5 } })
    await order([5, 2, 4, 6])
    await order([2, 4, 6, 5], 'beta')
    await item(5).dragTo(item(2), { targetPosition: { x: 30, y: 30 } })
    await order([2, 5, 4, 6])
    await page.getByRole('button', { name: '刷新', exact: true }).click()
    await ready()
    await order([2, 5, 4, 6])
    await page.reload()
    await ready()
    await order([2, 5, 4, 6])
    await page.locator('.search-input input').fill('本地排序')
    await order([2, 4, 6])
    await item(4).dragTo(item(2))
    await order([4, 2, 6])
    await page.getByRole('button', { name: '清除所有筛选', exact: true }).click()
    await order([4, 5, 2, 6])
    await row('alpha:p:1:m:2').click({ button: 'right' })
    await page.getByRole('menuitem', { name: '恢复默认排序' }).click()
    await order([2, 4, 6, 5])
    await page.reload()
    await ready()
    await order([2, 4, 6, 5])
    await source.click()
    const editor = page.locator('.comment-editor .ProseMirror')
    await editor.fill('草稿')
    await item(4).dragTo(item(2))
    await order([4, 2, 6, 5])
    assert.equal(await editor.textContent(), '草稿')
    await item(4).dragTo(row('beta:p:1:m:2:i:2'))
    await order([4, 2, 6, 5])
    await source.dragTo(row('beta:p:1:m:2'))
    await source.dragTo(row('alpha:p:1'))
    await source.dragTo(row('alpha:p:1:m:2:i:2'))
    assert.equal(saves.length, 0)
    await source.locator('..').dragTo(row('alpha:p:1:m:2'), { sourcePosition: { x: 36, y: 20 } })
    const moved = row('alpha:p:1:m:2:i:1')
    await moved.waitFor()
    await page.getByRole('button', { name: '编辑里程碑' }).getByText('阶段2').waitFor()
    await ready()
    reject = true
    await moved.dragTo(row('alpha:p:2'))
    await page.getByText('工作内容已被修改，请刷新后再移动。').waitFor()
    await ready()
    reject = false
    await moved.dragTo(row('alpha:p:2'))
    await row('alpha:p:2:m:2:i:1').waitFor()
    await ready()
    await page.getByRole('button', { name: '显示空项目和空里程碑' }).click()
    const empty = row('alpha:p:1:m:1')
    await empty.waitFor()
    const project = row('alpha:p:1')
    await project.locator('..').locator('.el-tree-node__expand-icon').click()
    await empty.waitFor({ state: 'hidden' })
    await row('alpha:p:2:m:2:i:1').hover()
    await page.mouse.down()
    await project.hover()
    await project.hover()
    await project.getByText('移到这里').waitFor()
    await empty.hover()
    await page.mouse.up()
    await source.waitFor()
    await ready()
    assert.ok(await source.evaluate(node => node.closest('[role=treeitem]').classList.contains('is-current')))
    assert.equal(await editor.textContent(), '草稿')
    assert.deepEqual(saves, [['test/alpha', 1, [1], 2], ['test/alpha', 1, [2], 2], ['test/alpha', 1, [2], 2], ['test/alpha', 1, [1], 1]])
    await page.getByRole('button', { name: '多选模式', exact: true }).click()
    assert.equal(await page.locator('.tree-node.issue[draggable=true]').count(), 0)
    assert.deepEqual(errors, [])
    console.log(virtual ? 'Virtual tree passed' : 'Regular tree passed')
    await page.close()
  }
} finally {
  await browser?.close()
  await server.close()
}
