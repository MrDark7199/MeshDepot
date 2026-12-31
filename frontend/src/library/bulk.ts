import { createSignal } from 'solid-js'
import type { GridMainDeps } from '../app/gridMain'
import { useI18n } from '../i18n/index'
import { api } from '../services/api'
import type { Collection, Design, Tag } from '../types'
import { makeTranslateError } from '../utils/authError'
import { displayName } from '../utils/designText'
import { errorKey } from '../utils/errorMessage'
import { plural } from './filters'
import type { Selection } from './selection'

export type Bulk = ReturnType<typeof createBulk>

/** Everything but putting it into a collection is up to the owner. */
export const isOwn = (design: Design) => !design.is_shared
export const canCheck = (design: Design) => isOwn(design) && !!design.source_url

/**
 * What can be done to several designs at once. The API knows one design per call,
 * so the calls go out one after another, and each failure is kept with the name
 * of its design instead of ending the run.
 */
export function createBulk(deps: GridMainDeps, selection: Selection) {
  const { translate, lang, translateDesigns } = useI18n()
  const translateError = makeTranslateError(translate)
  const [progress, setProgress] = createSignal<{ done: number; total: number } | null>(null)
  const [failures, setFailures] = createSignal<{ total: number; list: { name: string; reason: string }[] } | null>(null)
  const name = (design: Design) => displayName(design, lang(), translateDesigns())

  /** Resolves to the designs it worked for. */
  const run = async (designs: Design[], action: (design: Design) => Promise<unknown>, done: (count: number) => string) => {
    if (!designs.length || progress()) return []
    setFailures(null)
    const worked: Design[] = []
    const failed: { name: string; reason: string }[] = []
    for (const [index, design] of designs.entries()) {
      setProgress({ done: index, total: designs.length })
      try { await action(design); worked.push(design) }
      catch (failure) { failed.push({ name: name(design), reason: translateError(errorKey(failure)) }) }
    }
    setProgress(null)
    if (failed.length) setFailures({ total: designs.length, list: failed })
    else deps.showToast(done(worked.length))
    return worked
  }
  const reload = () => deps.loadDesigns(deps.search(), deps.filters(), deps.page())

  const own = () => selection.selected().filter(isOwn)
  return {
    progress, failures, name,
    dismiss: () => setFailures(null),
    toCollection: async (collection: Collection) => {
      const worked = await run(selection.selected(), design => api.addToCollection(collection.id, [design.id]), () => translate('toast_added_to_collection'))
      if (worked.length) deps.collectionsChanged()
    },
    toNewCollection: async (collectionName: string) => {
      const chosen = selection.selected()
      try {
        const created = await api.createCollection({ name: collectionName })
        await run(chosen, design => api.addToCollection(created.data.id, [design.id]), () => translate('toast_added_to_collection'))
        deps.collectionsChanged()
        return true
      } catch (failure) { deps.showToast(translateError(errorKey(failure)), 'error'); return false }
    },
    /** Takes the tag off when all of them carry it, and adds it otherwise. */
    toggleTag: async (tag: Tag) => {
      const has = (design: Design) => !!design.tags?.some(other => other.id === tag.id)
      const remove = own().every(has)
      await run(remove ? own() : own().filter(design => !has(design)), design => {
        const others = (design.tags ?? []).map(other => other.id).filter(id => id !== tag.id)
        return api.setDesignTags(design.id, remove ? others : [...others, tag.id])
      }, () => translate(remove ? 'lib_done_tag_removed' : 'lib_done_tag_added'))
      reload()
    },
    setHidden: async (hidden: boolean) => {
      await run(own().filter(design => !!design.is_hidden !== hidden), design => api.updateDesign(design.id, { is_hidden: hidden ? 1 : 0 }),
        () => translate(hidden ? 'lib_done_hidden' : 'lib_done_unhidden'))
      reload()
    },
    check: async () => {
      const queued = await run(selection.selected().filter(canCheck), design => api.syncDesign(design.id), () => translate('toast_sync_started'))
      if (queued.length) { deps.sync.markQueued(queued.map(design => design.id)); deps.sync.start() }
    },
    remove: async (designs: Design[], excludeFromSync: boolean) => {
      await run(designs, design => api.deleteDesign(design.id, excludeFromSync && !!design.source_url), count => plural(translate, 'lib_done_deleted', count))
      deps.collectionsChanged()
      reload()
    },
  }
}
