import { Show } from 'solid-js'
import type { JSX } from 'solid-js'
import { useI18n } from '../i18n/index'
import { Badges, Cover, Origin, Rating, SyncBar, designHref } from '../library/DesignParts'
import type { SyncState } from '../library/DesignParts'
import { canCheck } from '../library/bulk'
import { plural } from '../library/filters'
import { printTime } from '../library/format'
import type { Selection } from '../library/selection'
import type { Design } from '../types'
import { openDesignInNewWindow } from '../utils/designDisplay'
import { displayName } from '../utils/designText'
import { browserHandlesClick } from '../utils/navlink'
import { Icon } from './Icon'

/**
 * One design in the grid. Normally the name is a link that covers the whole
 * card, so a middle click opens a new tab as it would anywhere. With a
 * `selection` a click selects instead, and a double click opens.
 */
export function DesignCard(props: {
  design: Design
  index?: number
  onOpen: (design: Design) => void
  onSync?: (design: Design) => void
  sync?: SyncState
  selection?: Selection
  style?: JSX.CSSProperties
  onCoverLoad?: (image: HTMLImageElement) => void
}) {
  const { translate, lang, translateDesigns } = useI18n()
  const name = () => displayName(props.design, lang(), translateDesigns())
  const time = () => printTime(props.design.print_time_minutes)
  const files = () => props.design.file_count ? plural(translate, 'lib_files', props.design.file_count) : ''

  const inside = () => (
    <>
      <div class="md-lib-cover">
        <Cover path={props.design.cover_path} onLoad={props.onCoverLoad} />
        <div class="md-lib-badges"><Badges design={props.design} /></div>
        <SyncBar sync={props.sync} />
      </div>
      <div class="md-lib-card-text">
        <Show when={!props.selection} fallback={<b class="md-lib-name" title={name()}>{name()}</b>}>
          <a class="md-lib-name" href={designHref(props.design)} title={name()}
            onClick={event => { if (browserHandlesClick(event)) return; event.preventDefault(); props.onOpen(props.design) }}>{name()}</a>
        </Show>
        <p class="md-lib-by"><Origin design={props.design} /></p>
        <p class="md-lib-meta">
          <Show when={time()}><span class="time"><Icon name="clock" size={14} />{time()}</span></Show>
          <Rating value={props.design.rating} />
          <Show when={files()}><span class="files">{files()}</span></Show>
        </p>
      </div>
    </>
  )

  return (
    <Show when={props.selection} fallback={
      <article class="md-lib-card" style={props.style}>
        {inside()}
        <Show when={props.onSync && canCheck(props.design) && !props.sync?.status}>
          <button class="md-btn icon small md-lib-hover" title={translate('lib_check_update')} aria-label={translate('lib_check_update')}
            onClick={() => props.onSync!(props.design)}><Icon name="refresh" size={16} /></button>
        </Show>
      </article>
    }>{selection =>
      <div class="md-lib-card pick" classList={{ on: selection().has(props.design.id) }} role="option" data-id={props.design.id}
        aria-selected={selection().has(props.design.id)} aria-label={name()}
        tabindex={selection().cursor() === props.design.id ? 0 : -1}
        onClick={event => selection().click(event, props.design.id)}
        onDblClick={() => props.onOpen(props.design)}
        onMouseDown={event => { if (event.button === 1 || event.shiftKey) event.preventDefault() }}
        onAuxClick={event => { if (event.button === 1) { event.preventDefault(); openDesignInNewWindow(props.design.id) } }}>
        {inside()}
      </div>
    }</Show>
  )
}
