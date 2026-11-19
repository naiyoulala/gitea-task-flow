import type { Comment, Issue, IssueSearchMode, IssueSearchSource } from './types'

export function searchSources(issue: Issue): IssueSearchSource[] {
  const sources: IssueSearchSource[] = []
  if (issue.comments !== 0) sources.push('comments')
  if (!Array.isArray(issue.assets)) sources.push('attachments')
  return sources
}
export function commentSearchFields(comments: Comment[]): string[] {
  return comments.flatMap(comment => [comment.body, ...(comment.assets || []).map(asset => asset.name)]).filter(Boolean)
}

function inOrder(text: string, query: string): boolean {
  let offset = 0
  for (const character of query) {
    const index = text.indexOf(character, offset)
    if (index < 0) return false
    offset = index + character.length
  }
  return true
}

// Join prefixes of two or more distinct words in order, e.g. "exc" + "log".
function matchesPrefixes(words: string[], query: string): boolean {
  if (words.length < 2 || query.length < 4) return false
  const offsets = new Set([0])
  for (const word of words) {
    for (const start of [...offsets]) {
      let length = 0
      while (length < word.length && word[length] === query[start + length]) {
        length++
        if (length < 2) continue
        if (start + length === query.length) return true
        offsets.add(start + length)
      }
    }
  }
  return false
}

// The caller normalizes the query once for all fields in the filtered list.
export function matchesIssueText(text: string, query: string, mode: IssueSearchMode = 'smart'): boolean {
  const lower = text.toLowerCase()
  if (mode === 'exact') return lower === query
  if (lower.includes(query)) return true
  if (mode === 'contains' || query.length < 2 || !inOrder(lower, query)) return false
  const words = text.split(/[_\-.\s/\\]+|(?<=[a-z])(?=[A-Z])/).filter(Boolean).map(word => word.toLowerCase())
  return words.some(word => inOrder(word, query))
    || words.join('').includes(query)
    || inOrder(words.map(word => word[0]).join(''), query)
    || matchesPrefixes(words, query)
}

