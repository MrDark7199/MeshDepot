import { For, Show, createResource, createSignal } from 'solid-js'
import type { GridMainDeps } from '../app/gridMain'
import { Icon } from '../components/Icon'
import { detectPlatformFromUrl } from '../constants/platforms'
import { useI18n } from '../i18n/index'
import { api } from '../services/api'
import type { DownloadJob } from '../types'
import { makeTranslateError } from '../utils/authError'
import { errorKey } from '../utils/errorMessage'
import { noFilters, plural } from './filters'

/** Stands in for the designs until the first ones arrive. */
export function Skeleton(props: { row?: boolean }) {
  const { translate } = useI18n()
  return (
    <div class={props.row ? 'md-lib-list wait' : 'md-lib-grid wait'} role="status" aria-label={translate('lib_loading')}>
      <For each={Array.from({ length: props.row ? 10 : 18 })}>{() => <div class={props.row ? 'md-lib-wait-row' : 'md-lib-wait'}><i /><span /><span /></div>}</For>
    </div>
  )
}

export function LoadError(props: { deps: GridMainDeps }) {
  const { translate } = useI18n()
  return (
    <div class="md-empty md-lib-empty" role="alert">
      <Icon name="alert" size={28} class="bad" />
      <h2 class="md-h2">{translate('lib_error_title')}</h2>
      <p>{translate('lib_error_body')}</p>
      <button class="md-btn primary" onClick={props.deps.retryLoad}>{translate('lib_retry')}</button>
    </div>
  )
}

/** Nothing matches: says what is in the way, and offers to take it away. */
export function NoHits(props: { deps: GridMainDeps; filtered: boolean }) {
  const { translate } = useI18n()
  const { deps } = props
  const both = () => props.filtered && !!deps.search()
  // How many there would be without the filters - worth asking only when a
  // search and filters are both in the way.
  const [without] = createResource(() => both() && deps.search(), search => api.getDesigns(search, noFilters(), 1, 1).then(answer => answer.data?.total).catch(() => undefined))
  const hint = () => {
    if (!props.filtered) return translate('lib_nohit_hint')
    if (!both()) return translate('lib_nohit_filters_hint')
    const count = without.loading ? undefined : without()
    return count === undefined ? translate('lib_nohit_both') : count ? plural(translate, 'lib_nohit_without', count) : translate('lib_nohit_hint')
  }
  return (
    <div class="md-empty md-lib-empty">
      <Icon name="search" size={28} />
      <h2 class="md-h2">{deps.search() ? translate('lib_nohit_search', { query: deps.search() }) : translate('lib_nohit_filters')}</h2>
      <p>{hint()}</p>
      <Show when={props.filtered} fallback={<button class="md-btn primary" onClick={() => deps.setSearch('')}>{translate('lib_clear_search')}</button>}>
        <button class="md-btn primary" onClick={() => deps.setFilters(noFilters())}>{translate(both() ? 'lib_search_unfiltered' : 'lib_clear_filters')}</button>
      </Show>
    </div>
  )
}

/** A library without a single design: the first one can be fetched from here. */
export function EmptyLibrary(props: { deps: GridMainDeps }) {
  const { translate } = useI18n()
  const [url, setUrl] = createSignal('')
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal('')
  const submit = async (event: Event) => {
    event.preventDefault()
    const address = url().trim()
    if (!address) { setError(translate('error.url_required')); return }
    setBusy(true); setError('')
    try {
      await api.queueDownload({ source_url: address })
      props.deps.showToast(translate('toast_download_queued'))
      props.deps.downloads.startPolling([{ id: -Date.now(), status: 'pending', source_url: address, platform: detectPlatformFromUrl(address) } as DownloadJob])
    } catch (failure) { setError(makeTranslateError(translate)(errorKey(failure))) }
    finally { setBusy(false) }
  }
  return (
    <div class="md-empty md-lib-empty">
      <h2 class="md-h2">{translate('lib_empty_title')}</h2>
      <p>{translate('lib_empty_body')}</p>
      <form onSubmit={submit} noValidate>
        <div class="md-search">
          <Icon name="link" size={16} />
          <input class="md-input" type="url" value={url()} placeholder={translate('lib_empty_link')} aria-label={translate('lib_empty_link')}
            aria-invalid={!!error()} aria-describedby="md-lib-import-error" onInput={event => setUrl(event.currentTarget.value)} />
        </div>
        <button class="md-btn primary" disabled={busy()}>{translate('lib_import')}</button>
      </form>
      <p id="md-lib-import-error" class="bad" role="alert">{error()}</p>
      <div class="md-row">
        <button class="md-btn quiet" onClick={props.deps.openQueue}>{translate('lib_other_ways')}</button>
        {/* A library of hidden designs only looks empty as well. */}
        <Show when={!props.deps.filters().show_hidden}>
          <button class="md-btn quiet" onClick={() => props.deps.setFilters(current => ({ ...current, show_hidden: true }))}>{translate('lib_show_hidden')}</button>
        </Show>
      </div>
    </div>
  )
}
