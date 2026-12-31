import { Show, createEffect, createSignal, on } from 'solid-js'
import type { GridMainDeps } from '../app/gridMain'
import { CollectionView } from '../collections/CollectionView'
import { CollectionsOverview } from '../collections/CollectionsOverview'
import { useI18n } from '../i18n/index'
import { api } from '../services/api'
import type { Collection, DesignID } from '../types'
import { errorKey } from '../utils/errorMessage'
import { ConfirmModal } from './ConfirmModals'
import { Icon } from './Icon'
import '../collections/collections.css'

/**
 * The collections: all of them as tiles, or the one that is open. Which one that
 * is belongs to the caller, because it is part of the browser history.
 */
export function CollectionsPage(props: {
  collections: Collection[]
  showToast: (message: string, variant?: string) => void
  onChanged: () => void
  onOpenDesign: (id: DesignID) => void
  /** The open collection, or null for the overview. */
  openId: number | null
  onOpenCollection: (id: number | null) => void
  /** Asked for from outside: the form for a new collection is to be open. */
  startCreating: boolean
  onCreatingStarted: () => void
  sync: GridMainDeps['sync']
}) {
  const { translate } = useI18n()
  const [pendingDelete, setPendingDelete] = createSignal<Collection | null>(null)

  // This page lists hidden collections too - unlike the filter and the rest of
  // the app - so they can be unhidden again. It therefore loads its own list
  // with include_hidden, separate from the parent's hidden-excluded one.
  const [collections, setCollections] = createSignal<Collection[]>(props.collections)
  const [loaded, setLoaded] = createSignal(false)
  const [failed, setFailed] = createSignal(false)
  let latest = 0
  const load = async () => {
    const run = ++latest
    try {
      const response = await api.getCollections(true)
      if (run === latest) { setCollections(response.data || []); setFailed(false) }
    } catch { if (run === latest) setFailed(true) }
    finally { if (run === latest) setLoaded(true) }
  }
  load()
  // The parent's list changes when a design was put into a collection elsewhere.
  createEffect(on(() => props.collections, () => { load() }, { defer: true }))
  // Refresh both this page's hidden-inclusive list and the parent's (which feeds
  // the filter and grid), so a hide/unhide/rename shows everywhere at once.
  const refresh = () => { load(); props.onChanged() }

  const active = () => collections().find(collection => collection.id === props.openId)
  /** Shown at once, instead of only when the list has come back. */
  const change = (id: number, values: Partial<Collection>) =>
    setCollections(list => list.map(collection => collection.id === id ? { ...collection, ...values } : collection))
  const fail = (failure: unknown, fallback: string) => props.showToast(translate(errorKey(failure, fallback)), 'error')

  /** Resolves to true once the collection exists. */
  const create = async (name: string) => {
    try {
      const created = await api.createCollection({ name })
      props.showToast(translate('toast_collection_created'))
      setCollections(list => [...list, created.data].sort((a, b) => a.name.localeCompare(b.name)))
      refresh()
      props.onOpenCollection(created.data.id)
      return true
    } catch (failure) { fail(failure, 'error.internal'); return false }
  }

  const rename = async (collection: Collection, name: string) => {
    change(collection.id, { name })
    try {
      await api.updateCollection(collection.id, { name })
      props.showToast(translate('toast_collection_renamed'))
      refresh()
    } catch (failure) { change(collection.id, { name: collection.name }); fail(failure, 'cl_rename_failed') }
  }

  // Hiding keeps the collection and its designs; it only takes it out of the
  // filter, a design's details and the normal lists. This page still shows hidden
  // collections (marked), which is the way back to unhiding one.
  const toggleHidden = async (collection: Collection) => {
    const hidden = !collection.is_hidden
    try {
      await api.updateCollection(collection.id, { is_hidden: hidden })
      change(collection.id, { is_hidden: hidden })
      props.showToast(translate(hidden ? 'toast_collection_hidden' : 'toast_collection_unhidden'))
      refresh()
    } catch (failure) { fail(failure, 'cl_change_failed') }
  }

  const remove = async (collection: Collection) => {
    setPendingDelete(null)
    try {
      await api.deleteCollection(collection.id)
      props.showToast(translate('toast_collection_deleted'))
      if (props.openId === collection.id) props.onOpenCollection(null)
      setCollections(list => list.filter(other => other.id !== collection.id))
      refresh()
    } catch (failure) { fail(failure, 'cl_delete_failed') }
  }

  return (
    <main class="md-cl">
      <Show when={props.openId} keyed fallback={
        <CollectionsOverview collections={collections()} loaded={loaded()} failed={failed()} onRetry={load} onOpen={props.onOpenCollection} onCreate={create}
          startCreating={props.startCreating} onCreatingStarted={props.onCreatingStarted} />
      }>
        <Show when={active()} fallback={
          <Show when={loaded()} fallback={<div class="md-cl-wait"><div class="md-spinner" role="status" aria-label={translate('label_loading')} /></div>}>
            <div class="md-empty">
              <Icon name="folder" size={32} />
              <h1 class="md-h2">{translate(failed() ? 'cl_error_title' : 'cl_gone_title')}</h1>
              <Show when={failed()}><p>{translate('cl_error_hint')}</p></Show>
              <button type="button" class="md-btn" onClick={() => failed() ? load() : props.onOpenCollection(null)}>{translate(failed() ? 'cl_try_again' : 'cl_all')}</button>
            </div>
          </Show>
        }>
          {collection => (
            <CollectionView collection={collection()} showToast={props.showToast} onOpenDesign={props.onOpenDesign} sync={props.sync}
              onBack={() => props.onOpenCollection(null)} onContentChanged={refresh}
              onRename={name => rename(collection(), name)} onToggleHidden={() => toggleHidden(collection())} onDelete={() => setPendingDelete(collection())} />
          )}
        </Show>
      </Show>
      <Show when={pendingDelete()}>
        {collection => (
          <ConfirmModal title={translate('delete_collection_title')} body={translate('delete_collection_body', { name: collection().name })}
            confirmLabel={translate('cl_delete')} danger onClose={() => setPendingDelete(null)} onConfirm={() => remove(collection())} />
        )}
      </Show>
    </main>
  )
}
