import { createEffect, createSignal, on } from 'solid-js'
import type { Design, DesignID } from '../types'

export type Selection = ReturnType<typeof createSelection>

/**
 * Which designs of the page are selected, by id: the list is replaced whenever
 * it is refreshed in the background, and a selection has to outlive that.
 */
export function createSelection(designs: () => Design[]) {
  const [ids, setIds] = createSignal<ReadonlySet<DesignID>>(new Set())
  /** Where a Shift selection starts, and where the arrow keys go on from. */
  const [anchor, setAnchor] = createSignal<DesignID | null>(null)
  const [cursor, setCursor] = createSignal<DesignID | null>(null)

  // What is no longer listed cannot be seen, and so must not be acted on.
  createEffect(on(designs, list => {
    const listed = new Set(list.map(design => design.id))
    setIds(current => [...current].every(id => listed.has(id)) ? current : new Set([...current].filter(id => listed.has(id))))
    if (cursor() && !listed.has(cursor()!)) { setCursor(null); setAnchor(null) }
  }, { defer: true }))

  const only = (id: DesignID) => { setIds(new Set([id])); setAnchor(id); setCursor(id) }
  const toggle = (id: DesignID) => {
    setIds(current => { const next = new Set(current); if (!next.delete(id)) next.add(id); return next })
    setAnchor(id); setCursor(id)
  }
  const extendTo = (id: DesignID) => {
    const list = designs().map(design => design.id)
    const from = list.indexOf(anchor() ?? id)
    const to = list.indexOf(id)
    setIds(new Set(list.slice(Math.min(from, to), Math.max(from, to) + 1)))
    setCursor(id)
  }

  return {
    ids, cursor, only, toggle, extendTo,
    has: (id: DesignID) => ids().has(id),
    size: () => ids().size,
    selected: () => designs().filter(design => ids().has(design.id)),
    all: () => setIds(new Set(designs().map(design => design.id))),
    clear: () => { setIds(new Set<DesignID>()); setAnchor(null) },
    /** A click the way a file manager reads it. */
    click: (event: MouseEvent, id: DesignID) => {
      if (event.shiftKey) extendTo(id)
      else if (event.ctrlKey || event.metaKey) toggle(id)
      else only(id)
    },
  }
}
