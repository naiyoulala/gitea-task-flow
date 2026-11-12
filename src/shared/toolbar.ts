// Reserve the overflow button only when the complete toolbar does not fit.
export function visibleToolbarItems(available: number, widths: number[], gap = 6, moreWidth = 32): number {
  if (widths.reduce((sum, width) => sum + width, 0) + Math.max(0, widths.length - 1) * gap <= available) return widths.length
  let used = moreWidth, count = 0
  for (const width of widths) {
    if (used + gap + width > available) break
    used += gap + width
    count++
  }
  return count
}
