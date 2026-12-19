import { buildTree } from '../../shared/tree'
import type { Snapshot, TreeNode } from '../../shared/types'

// Only rows involved in a drag have a rank. Ranks are a permutation of their
// issue numbers, in descending order, compatible with existing local preferences.
export type IssueRanks = Record<number, number>
export type IssueOrders = Record<string, IssueRanks>

export function readIssueOrders(key: string): IssueOrders {
  const orders: IssueOrders = {}
  try {
    const saved = JSON.parse(localStorage.getItem(key) || '{}')
    for (const [group, value] of Object.entries(saved)) {
      if (!/:p:\d+:m:\d+$/.test(group) || !value || typeof value !== 'object' || Array.isArray(value)) continue
      const ranks = Object.values(value)
      if (ranks.length && new Set(ranks).size === ranks.length &&
        ranks.every(n => Number.isSafeInteger(n) && n > 0 && Object.hasOwn(value, n))) {
        orders[group] = value as IssueRanks
      }
    }
  } catch { /* Use the default milestone order when storage is unavailable. */ }
  return orders
}

export function orderDirectory(nodes: TreeNode[], ranksFor: (group: TreeNode) => IssueRanks | undefined): TreeNode[] {
  return nodes.map(node => {
    if (!node.children?.length) return node
    if (node.kind !== 'milestone') return { ...node, children: orderDirectory(node.children, ranksFor) }
    if (node.children.length < 2) return node
    const ranks = ranksFor(node)
    if (!ranks) return node
    // buildTree already sorts dated rows first and undated rows by descending number.
    // Fill only the custom positions, leaving new and untouched rows in that order.
    const ranked = (row: TreeNode) => ranks[row.issueNumber!] !== undefined
    const custom = node.children.filter(ranked).sort((a, b) => ranks[b.issueNumber!] - ranks[a.issueNumber!])
    let index = 0
    return { ...node, children: node.children.map(row => ranked(row) ? custom[index++] : row) }
  })
}

function includeHiddenRows(rows: TreeNode[], ranks: IssueRanks, snapshot: Snapshot): TreeNode[] {
  const visible = new Set(rows.map(row => row.issueNumber!))
  if (Object.keys(ranks).every(number => visible.has(Number(number)))) return rows
  // A previously sorted row can be hidden by search or other filters. Reconstruct
  // just this group on drop so newly ranked items don't displace the hidden row.
  const { projectId, milestoneId } = rows[0]
  const issues = snapshot.issues.filter(issue => visible.has(issue.number) || ranks[issue.number] !== undefined)
  const tree = buildTree(snapshot.repository.full_name, issues, [], [], {
    state: 'all', search: '', assignees: [], projectIds: [projectId], milestoneIds: [milestoneId ?? 0]
  })
  return orderDirectory(tree, () => ranks)[0]?.children?.[0]?.children ?? rows
}

export function reorderIssues(rows: TreeNode[], ranks: IssueRanks = {}, from: number, to: number, snapshot: Snapshot): IssueRanks {
  if (!rows[from] || !rows[to] || from === to) return ranks
  const first = Math.min(from, to), last = Math.max(from, to)
  const numbers = rows.map(row => row.issueNumber!)
  const [moved] = numbers.splice(from, 1)
  numbers.splice(to, 0, moved)
  const visible = numbers.filter((number, index) => (index >= first && index <= last) || ranks[number] !== undefined)
  const affected = new Set(visible)
  const ordered = includeHiddenRows(rows, ranks, snapshot).map(row => row.issueNumber!)
    .filter(number => affected.has(number) || ranks[number] !== undefined)
  const slots = ordered.map(number => ranks[number] ?? number).sort((a, b) => b - a)
  const next = { ...ranks }
  let cursor = 0
  ordered.forEach((number, index) => {
    next[affected.has(number) ? visible[cursor++] : number] = slots[index]
  })
  return next
}
