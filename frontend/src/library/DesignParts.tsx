import { Show, createEffect, createSignal, on } from 'solid-js'
import { CardStatusBar } from '../components/CardStatusBar'
import type { CardStatusKind } from '../components/CardStatusBar'
import { Icon } from '../components/Icon'
import { platformLabel } from '../constants/platforms'
import { useI18n } from '../i18n/index'
import { useAuth } from '../services/AuthContext'
import { api } from '../services/api'
import type { Design, SyncStatus, SyncStep } from '../types'
import { syncStepLabel } from '../utils/designDisplay'
import { displayAuthor } from '../utils/designText'

export interface SyncState { status?: SyncStatus; progress?: number; step?: SyncStep }

/** The app's own address of a design, for links the browser may open itself. */
export const designHref = (design: Pick<Design, 'id'>) => `${window.location.pathname}?design=${encodeURIComponent(design.id)}`

/** The cover, or a quiet stand-in when there is none or it does not load. */
export function Cover(props: { path?: string | null; onLoad?: (image: HTMLImageElement) => void }) {
  const [broken, setBroken] = createSignal(false)
  createEffect(on(() => props.path, () => setBroken(false), { defer: true }))
  return (
    <Show when={props.path && !broken()} fallback={<span class="md-lib-nocover"><Icon name="cube" size={32} /></span>}>
      <img src={api.coverUrl(props.path!)} alt="" loading="lazy" decoding="async" draggable={false}
        onLoad={event => props.onLoad?.(event.currentTarget)} onError={() => setBroken(true)} />
    </Show>
  )
}

/** Who made it and where it is from. The themes show one of the two, or both. */
export function Origin(props: { design: Design }) {
  const { translate } = useI18n()
  const { user } = useAuth()
  const own = () => props.design.source_platform === 'manual' && !props.design.is_shared
  const author = () => displayAuthor(props.design, user()?.name)
  return (
    <Show when={!own()} fallback={<span class="own">{translate('lib_your_upload')}</span>}>
      <Show when={author()}><span class="author">{author()}</span></Show>
      <Show when={props.design.source_platform}>
        <Show when={author()}><span class="comma">, </span></Show>
        <span class="platform">{platformLabel(props.design.source_platform!, translate)}</span>
      </Show>
    </Show>
  )
}

/** What sets a design apart from the others: shared, hidden, gone at its source. */
export function Badges(props: { design: Design }) {
  const { translate } = useI18n()
  return (
    <>
      <Show when={props.design.is_shared}>
        <span class="md-lib-badge shared"><Icon name="share" size={13} /><span class="md-ellipsis">
          {props.design.shared_by_name ? translate('lib_badge_shared_by', { name: props.design.shared_by_name }) : translate('lib_badge_shared')}
        </span></span>
      </Show>
      <Show when={props.design.is_hidden}>
        <span class="md-lib-badge"><Icon name="eyeOff" size={13} />{translate('lib_badge_hidden')}</span>
      </Show>
      <Show when={(props.design as { source_deleted?: number }).source_deleted}>
        <span class="md-lib-badge gone"><Icon name="alert" size={13} />{translate('lib_badge_gone')}</span>
      </Show>
    </>
  )
}

export function Rating(props: { value?: number }) {
  const { translate } = useI18n()
  return (
    <Show when={(props.value ?? 0) > 0}>
      <span class="md-lib-rating" title={translate('lib_rating', { count: props.value! })} aria-label={translate('lib_rating', { count: props.value! })}>
        <Icon name="star" size={13} fill="currentColor" />{props.value}
      </span>
    </Show>
  )
}

/** The state of an update check, while there is one. */
export function SyncBar(props: { sync?: SyncState; inline?: boolean }) {
  const { translate } = useI18n()
  const label = () => {
    const { status, progress, step } = props.sync ?? {}
    if (status !== 'syncing') return translate(`sync_status_${status}`)
    return syncStepLabel(translate, step) ?? (progress ? `${translate('sync_status_syncing')} ${progress}%` : translate('sync_status_syncing'))
  }
  return (
    <Show when={props.sync?.status}>
      {status => <CardStatusBar inline={props.inline} kind={status() === 'syncing' ? 'active' : status() as CardStatusKind} label={label()} />}
    </Show>
  )
}
