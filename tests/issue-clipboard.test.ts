import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { watchIssueClipboard } from '../src/main/issueClipboard'
import { issue, repository } from './fixtures'

const session = { baseUrl: 'https://gitea.test/git', generation: 3, user: issue.user,
  repositories: [repository, { ...repository, full_name: 'team/second' }] }
const first = session.baseUrl + '/team/repo/issues/7'
const second = session.baseUrl + '/TEAM/Second/issues/7#comment-12'
const target = (repo: string) => ({ context: { repo, generation: 3 }, number: 7 })

function setup() {
  let value = first
  const clipboard = {
    readText: vi.fn(async () => value),
    writeText: vi.fn(async (text: string) => { value = text })
  }
  const open = vi.fn(async () => {})
  const watch = watchIssueClipboard(session, clipboard, open)
  async function sample(text: string) {
    value = text
    await vi.advanceTimersByTimeAsync(750)
  }
  return { watch, clipboard, open, sample }
}
beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers() })

it('opens newly sampled absolute issue links in the connected workspace', async () => {
  const { sample, open } = setup()
  await sample(first)
  for (const invalid of [
    'team/repo/issues/7', first + '\n附加文字', 'https://other.test/git/team/repo/issues/7',
    session.baseUrl + '/team/hidden/issues/7', session.baseUrl + '/team/repo/issues/'
  ]) await sample(invalid)
  expect(open).not.toHaveBeenCalled()
  await sample(' ' + second + ' ')
  await sample(second)
  await sample(second.replace('comment-12', 'comment-13'))
  await sample(first)
  await sample('')
  await sample(first)
  expect(open.mock.calls).toEqual([[target('team/second')], [target('team/second')], [target('team/repo')], [target('team/repo')]])
})

it('ignores an in-flight read during an app copy and resumes after a clipboard read failure', async () => {
  const { clipboard, watch, open, sample } = setup()
  let finishRead!: (value: string) => void
  clipboard.readText.mockImplementationOnce(() => new Promise(resolve => { finishRead = resolve }))
  await sample(second)
  await watch.copyLink(second)
  finishRead(first)
  await sample(second)
  expect(open).not.toHaveBeenCalled()
  clipboard.readText.mockRejectedValueOnce(new Error('busy'))
  await sample(first)
  await sample(first)
  expect(open.mock.calls).toEqual([[target('team/repo')]])
})

it('discards a clipboard read that finishes after logout and stops polling', async () => {
  const { clipboard, watch, open, sample } = setup()
  let finishRead!: (value: string) => void
  clipboard.readText.mockImplementationOnce(() => new Promise(resolve => { finishRead = resolve }))
  await sample(second)
  watch.stop()
  finishRead(second)
  await sample(second)
  expect(open).not.toHaveBeenCalled()
  expect(clipboard.readText).toHaveBeenCalledTimes(2)
})
