import { describe, expect, it } from 'vitest'
import { linkedIssueTarget } from '../src/shared/issueWindow'

const base = 'https://gitea.test/git/'
const resolve = (href: string) => linkedIssueTarget(href, base, ['team/tasks', '组/项目'], 4, base + 'team/tasks/issues/1')

describe('connected issue links', () => {
  it('resolves links relative to the issue and preserves the selected repository name', () => {
    expect(resolve('42#discussion')).toEqual({ context: { repo: 'team/tasks', generation: 4 }, number: 42 })
    expect(resolve(base + 'TEAM/Tasks/issues/3/?q=1')).toEqual({ context: { repo: 'team/tasks', generation: 4 }, number: 3 })
    expect(resolve('/git/%E7%BB%84/%E9%A1%B9%E7%9B%AE/issues/42')?.context.repo).toBe('组/项目')
  })
  it.each([
    'https://other.test/git/team/tasks/issues/2', 'http://gitea.test/git/team/tasks/issues/2',
    'https://someone@gitea.test/git/team/tasks/issues/2', '/git2/team/tasks/issues/2',
    '/git/team/other/issues/2', '/git/team/tasks/issues', '/git/team/tasks/pulls/2',
    '0', '9007199254740993', '2/edit', '#heading', 'http://[', '/git/%zz/tasks/issues/2'
  ])('leaves unrelated or invalid links alone (%s)', href => {
    expect(resolve(href)).toBeUndefined()
  })
})
