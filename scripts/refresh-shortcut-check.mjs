import assert from 'node:assert/strict'
import { setTimeout } from 'node:timers/promises'

// Shared checks exercise the actual keyboard event in both Web and Electron.
export async function checkRefreshShortcut(page, requestCount) {
  const idle = () => page.waitForFunction(() => !document.querySelector('.tree-panel .el-loading-mask') && !document.querySelector('.detail-panel > .el-loading-mask'))
  const refreshed = async before => {
    for (let attempt = 0; requestCount() === before && attempt < 200; attempt++) await setTimeout(25)
    assert.ok(requestCount() > before, 'F5 must fetch the workspace')
    await idle()
    assert.equal(await page.evaluate(() => window.__refreshShortcutSentinel), 'alive', 'F5 must not reload the page')
  }
  await idle()
  await page.evaluate(() => { window.__refreshShortcutSentinel = 'alive' })
  const selected = await page.locator('.detail-panel .issue-id').innerText()
  let before = requestCount()
  await page.keyboard.press('F5'); await refreshed(before)
  assert.equal(await page.locator('.detail-panel .issue-id').innerText(), selected)

  await page.getByRole('button', { name: '编辑标题', exact: true }).click()
  const editor = page.getByRole('region', { name: /编辑工作内容/ })
  await editor.waitFor()
  const title = await editor.locator('input').first().inputValue()
  before = requestCount()
  await editor.locator('input').first().press('F5')
  await setTimeout(100)
  assert.equal(requestCount(), before, 'F5 must not refresh through an open editor')
  assert.equal(await editor.locator('input').first().inputValue(), title)
  assert.equal(await page.evaluate(() => window.__refreshShortcutSentinel), 'alive')
  await editor.getByRole('button', { name: '取消', exact: true }).click()
  await editor.waitFor({ state: 'hidden' })

  const comment = page.locator('.comment-editor .ProseMirror')
  await comment.fill('F5 快捷键保护的评论草稿')
  before = requestCount()
  await comment.press('F5')
  const confirmation = page.locator('.el-message-box').filter({ hasText: '未保存的评论' })
  await confirmation.waitFor()
  await page.keyboard.press('F5')
  assert.equal(await page.locator('.el-message-box:visible').count(), 1)
  await confirmation.locator('.el-message-box__headerbtn').click()
  await confirmation.waitFor({ state: 'hidden' })
  assert.equal(await comment.textContent(), 'F5 快捷键保护的评论草稿')
  assert.equal(requestCount(), before)
  await comment.press('F5')
  await confirmation.getByRole('button', { name: '放弃评论', exact: true }).click()
  await refreshed(before)
  assert.equal(await comment.textContent(), '')
  console.log('F5 refresh verified: no reload, selected detail retained, editor protected, draft confirmation and duplicate guard.')
}
