import { For, Show } from 'solid-js'
import { Icon } from '../components/Icon'
import { platformLabel } from '../constants/platforms'
import { useI18n } from '../i18n/index'
import type { Design } from '../types'
import { formatDate, formatDateTime } from '../utils/datetime'
import { displayDescription, displayName } from '../utils/designText'
import { browserHandlesClick } from '../utils/navlink'
import { Cover, designHref } from './DesignParts'
import { plainText } from './format'

/** The design that changed last, large, and the three before it beside it. */
export function InkHero(props: { designs: Design[]; onOpen: (design: Design) => void }) {
  const { translate, lang, translateDesigns } = useI18n()
  const first = () => props.designs[0]
  const name = (design: Design) => displayName(design, lang(), translateDesigns())
  const words = () => plainText(displayDescription(first(), lang(), translateDesigns()))
  const line = () => {
    const design = first()
    const date = formatDateTime(design.updated_at, lang())
    if (!design.current_version) return translate('lib_hero_date', { date })
    const own = !design.source_platform || design.source_platform === 'manual'
    return translate(own ? 'lib_hero_version_own' : 'lib_hero_version',
      { version: design.current_version, platform: own ? '' : platformLabel(design.source_platform!, translate), date })
  }
  const open = (event: MouseEvent, design: Design) => {
    if (browserHandlesClick(event)) return
    event.preventDefault(); props.onOpen(design)
  }
  return (
    <section class="md-lib-hero">
      <a class="photo" href={designHref(first())} tabindex="-1" aria-hidden="true" onClick={event => open(event, first())}><Cover path={first().cover_path} /></a>
      <div class="text">
        <h1 class="md-h1">{name(first())}</h1>
        <p class="md-muted">{line()}</p>
        <Show when={words()}><p class="words">{words()}</p></Show>
        <div class="md-row">
          <a class="md-btn primary" href={designHref(first())} onClick={event => open(event, first())}>{translate('lib_open_design')}</a>
          <Show when={first().source_url && first().source_platform !== 'manual'}>
            <a class="md-btn source" href={first().source_url} target="_blank" rel="noopener noreferrer">
              {translate('lib_open_source', { platform: platformLabel(first().source_platform!, translate) })}<Icon name="external" size={16} />
            </a>
          </Show>
        </div>
      </div>
      <Show when={props.designs.length > 1}>
        <div class="next">
          <For each={props.designs.slice(1, 4)}>{design =>
            <a href={designHref(design)} onClick={event => open(event, design)}>
              <span class="mini"><Cover path={design.cover_path} /></span>
              <span><b class="md-ellipsis">{name(design)}</b>
                {design.current_version ? translate('lib_side_version', { version: design.current_version, date: formatDate(design.updated_at, lang()) })
                  : translate('lib_hero_date', { date: formatDate(design.updated_at, lang()) })}</span>
            </a>
          }</For>
        </div>
      </Show>
    </section>
  )
}
