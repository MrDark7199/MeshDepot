import { For } from 'solid-js'
import { api } from '../services/api'
import type { ShareLink } from '../types'
import { Icon } from './Icon'

/**
 * The share-link half of sharing: create one with a lifetime, copy it, revoke
 * it. Kept out of the page component because it is self-contained and that
 * component is long enough.
 */
export function ShareLinkSection(props: {
  links: ShareLink[]
  days: string
  onDays: (days: string) => void
  creating: boolean
  copiedToken: string
  onCreate: () => void
  onCopy: (token: string) => void
  onDelete: (linkId: number) => void
  translate: (key: string, vars?: Record<string, string | number>) => string
  formatDate: (stamp: string) => string
}) {
  const expiryText = (link: ShareLink) => {
    if (link.expired) return props.translate('share_link_expired')
    if (!link.expires_at) return props.translate('share_link_no_expiry')
    return props.translate('share_link_until', { date: props.formatDate(link.expires_at) })
  }

  return (
    <section class="md-design-links">
      <h3 class="md-h3">{props.translate('share_link_heading')}</h3>
      <p class="md-hint">{props.translate('share_link_hint')}</p>

      <For each={props.links}>{link => (
        <div class="md-design-link" classList={{ expired: !!link.expired }}>
          <input class="md-input" readonly value={api.shareLinkUrl(link.token)} aria-label={props.translate('dsgn_link_address')} onFocus={event => event.currentTarget.select()} />
          <button class="md-btn" onClick={() => props.onCopy(link.token)}>
            <Icon name={props.copiedToken === link.token ? 'check' : 'link'} size={16} />
            {props.copiedToken === link.token ? props.translate('share_link_copied') : props.translate('share_link_copy')}
          </button>
          <span class="md-muted">{expiryText(link)}, {props.translate('share_link_views', { count: link.view_count })}</span>
          <button class="md-btn small quiet" onClick={() => props.onDelete(link.id)}>{props.translate('share_link_revoke')}</button>
        </div>
      )}</For>

      <div class="md-design-link-new">
        <label class="md-design-days">
          <input class="md-input" type="number" min="0" max="3650" value={props.days} onInput={event => props.onDays(event.currentTarget.value)} />
          <span>{props.translate('share_link_days_unit')}</span>
        </label>
        <button class="md-btn" onClick={props.onCreate} disabled={props.creating}>
          <Icon name="plus" size={16} />{props.translate(props.links.length ? 'dsgn_create_another' : 'share_link_create')}
        </button>
      </div>
      <p class="md-hint">{props.translate('share_link_days_hint')}</p>
    </section>
  )
}
