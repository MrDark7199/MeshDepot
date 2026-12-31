import { createSignal } from 'solid-js'

/** Width divided by height of every cover seen so far, by its path. */
const [ratios, setRatios] = createSignal<Record<string, number>>({})
const FALLBACK = 4 / 3

// Covers finish loading one by one, and every change moves the rows below it.
// Taken over together once per frame, a page of photos settles in a few steps.
let waiting: Record<string, number> = {}
let frame = 0
export function rememberRatio(path: string | undefined, image: HTMLImageElement) {
  if (!path || !image.naturalWidth || !image.naturalHeight || ratios()[path]) return
  waiting[path] = image.naturalWidth / image.naturalHeight
  cancelAnimationFrame(frame)
  frame = requestAnimationFrame(() => { const next = waiting; waiting = {}; setRatios(known => ({ ...known, ...next })) })
}
/** Kept within limits, so a banner or a very tall photo does not take over a row. */
export const ratioOf = (path?: string | null) => Math.min(2, Math.max(.7, (path && ratios()[path]) || FALLBACK))

export interface Box { width: number; height: number }

/**
 * Sets photos of any shape into rows that all end at the right edge. A row takes
 * photos until it would be lower than the height aimed for. The last one is not
 * stretched: two photos blown up to the full width would dwarf the rest.
 */
export function justify(shapes: number[], width: number, target: number, gap: number): Box[] {
  const boxes: Box[] = []
  let row: number[] = []
  const place = (height: number) => {
    // Rounded down, or the sum could be a hair too wide and the last photo wraps.
    for (const ratio of row) boxes.push({ width: Math.floor(ratio * height * 10) / 10, height: Math.round(height) })
    row = []
  }
  const heightOf = (candidates: number[]) => (width - gap * (candidates.length - 1)) / candidates.reduce((sum, ratio) => sum + ratio, 0)
  for (const ratio of shapes) {
    const before = row.length ? heightOf(row) : Infinity
    const after = heightOf([...row, ratio])
    if (after >= target) { row.push(ratio); continue }
    // Whichever comes closer to the height aimed for: with this photo or without.
    if (before - target < target - after && row.length) { place(before); row.push(ratio) }
    else { row.push(ratio); place(after) }
    if (row.length && heightOf(row) < target) place(heightOf(row))
  }
  if (row.length) place(Math.min(target, heightOf(row)))
  return boxes
}
