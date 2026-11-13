export const zoomOptions = [50, 75, 80, 90, 100, 110, 125, 150] as const
export const zoomStorageKey = 'gitea-task-flow.zoom'
export function isZoomPercent(value: unknown): value is number {
  return typeof value === 'number' && (zoomOptions as readonly number[]).includes(value)
}
export function parseZoomPreference(value: string | null): number {
  const percent = Number(value)
  return isZoomPercent(percent) ? percent : 100
}
