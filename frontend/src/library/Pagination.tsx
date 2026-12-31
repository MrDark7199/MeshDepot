import { For, Show } from 'solid-js'
import type { GridMainDeps } from '../app/gridMain'
import { Icon } from '../components/Icon'
import { useI18n } from '../i18n/index'

export function Pagination(props: { deps: GridMainDeps }) {
  const { translate } = useI18n()
  const { page, perPage, totalDesigns, setPage, loadDesigns, search, filters } = props.deps
  const last = () => Math.ceil(totalDesigns() / perPage())
  const goTo = (target: number) => {
    setPage(target); loadDesigns(search(), filters(), target)
    window.scrollTo(0, 0)
  }
  /** The first page, the last, and the ones around this; null marks a gap. */
  const pages = () => {
    const near = [1, page() - 1, page(), page() + 1, last()].filter((target, at, all) => target >= 1 && target <= last() && all.indexOf(target) === at).sort((a, b) => a - b)
    return near.flatMap((target, at) => at && target - near[at - 1] > 1 ? [null, target] : [target])
  }
  return (
    <Show when={totalDesigns() > perPage()}>
      <nav class="md-lib-pages" aria-label={translate('lib_pages')}>
        <button class="md-btn icon" disabled={page() === 1} aria-label={translate('lib_prev')} onClick={() => goTo(page() - 1)}><Icon name="chevronLeft" /></button>
        <For each={pages()}>{target => target === null ? <span aria-hidden="true">…</span> :
          <button class="md-btn icon" classList={{ on: page() === target }} aria-label={translate('lib_page', { count: target })}
            aria-current={page() === target ? 'page' : undefined} onClick={() => goTo(target)}>{target}</button>
        }</For>
        <button class="md-btn icon" disabled={page() >= last()} aria-label={translate('lib_next')} onClick={() => goTo(page() + 1)}><Icon name="chevronRight" /></button>
        <span class="md-muted">{(page() - 1) * perPage() + 1}–{Math.min(page() * perPage(), totalDesigns())} / {totalDesigns()}</span>
      </nav>
    </Show>
  )
}
