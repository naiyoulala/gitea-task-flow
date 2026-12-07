import type { ObjectDirective } from 'vue'

const gap = 14
const minWidth = 320

function arrange(grid: HTMLElement) {
  const cards = Array.from(grid.children) as HTMLElement[]
  if (!grid.clientWidth || !cards.length) return
  const count = Math.min(cards.length, Math.max(1, Math.floor((grid.clientWidth + gap) / (minWidth + gap))))
  const tracks = `repeat(${count}, minmax(0, 1fr))`
  if (grid.style.gridTemplateColumns !== tracks) {
    for (const card of cards) card.style.gridColumnStart = '1'
    grid.style.gridTemplateColumns = tracks
  }
  // Measure at the new column width before placing cards in their shortest column.
  const heights = cards.map(card => card.offsetHeight)
  const bottoms = Array<number>(count).fill(0)
  cards.forEach((card, index) => {
    const top = Math.min(...bottoms)
    const column = bottoms.indexOf(top)
    card.style.gridColumnStart = String(column + 1)
    card.style.marginTop = `${top}px`
    bottoms[column] = top + heights[index] + gap
  })
}

const observers = new WeakMap<HTMLElement, ResizeObserver>()

function observeCards(grid: HTMLElement) {
  const observer = observers.get(grid)!
  observer.disconnect()
  observer.observe(grid)
  for (const card of grid.children) observer.observe(card)
  arrange(grid)
}

export const vDashboardMasonry: ObjectDirective<HTMLElement> = {
  mounted(grid) {
    observers.set(grid, new ResizeObserver(() => arrange(grid)))
    observeCards(grid)
  },
  updated: observeCards,
  unmounted(grid) {
    observers.get(grid)?.disconnect()
    observers.delete(grid)
  }
}
