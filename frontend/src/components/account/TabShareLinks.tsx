import { For, Show, createSignal } from 'solid-js'
import { Icon } from '../Icon'
import { useI18n } from '../../i18n/index'
import { api } from '../../services/api'
import { Cell, ConfirmDialog, Loading, Notice, Row, Section, Status, Table } from '../../settings/ui'
import type { User, UserShareLink } from '../../types'
import { formatDate } from '../../utils/datetime'
import { errorKey } from '../../utils/errorMessage'

/**
 * Every link the member has handed out, across all of their designs.
 *
 * A link lives on one design, and a design nobody opens is where a forgotten
 * link sits. This is the one place that shows all of them - with what they
 * point at, when they run out and a way to end them.
 */
export function TabShareLinks(props: { user: User; translate: any; showToast: (message: string, variant?: string) => void }) {
  const { lang } = useI18n()
  const [links, setLinks] = createSignal<UserShareLink[]>([])
  const [loaded, setLoaded] = createSignal(false)
  const [loadError, setLoadError] = createSignal('')
  // A link that still works is asked about first: whoever holds it is locked out.
  const [pending, setPending] = createSignal<UserShareLink | null>(null)
  const [copied, setCopied] = createSignal('')

  const load = () => api.getUserShareLinks(props.user.id)
    .then(response => { setLinks(response.data || []); setLoadError('') })
    .catch((failure: unknown) => setLoadError(props.translate(errorKey(failure))))
    .finally(() => setLoaded(true))
  load()

  const remove = async (link: UserShareLink) => {
    try {
      await api.deleteShareLink(link.design_id, link.id)
      props.showToast(props.translate('share_link_revoked'))
      load()
    } catch (failure: unknown) {
      props.showToast(props.translate(errorKey(failure)), 'error')
    }
  }

  const copy = async (token: string) => {
    const url = api.shareLinkUrl(token)
    try {
      await navigator.clipboard.writeText(url)
      setCopied(token)
      setTimeout(() => setCopied(current => current === token ? '' : current), 2000)
    } catch { window.prompt(props.translate('share_link_copy'), url) }
  }

  const expiry = (link: UserShareLink) => {
    if (link.expired) return props.translate('share_link_expired')
    if (!link.expires_at) return props.translate('share_link_no_expiry')
    return props.translate('share_link_until', { date: formatDate(link.expires_at, lang()) })
  }

  return (
    <Show when={loaded()} fallback={<Loading />}>
      <Section wide title={props.translate('set_links_title')} hint={props.translate('set_links_hint')}>
        <Show when={!loadError()} fallback={<Notice>{loadError()}</Notice>}>
          <Show when={links().length > 0} fallback={<p class="md-settings-none">{props.translate('share_links_tab_empty')}</p>}>
            <Table columns="minmax(0, 1.7fr) minmax(0, 1fr) 80px 190px" head={[props.translate('set_col_design'), props.translate('set_col_valid'), props.translate('set_col_views'), '']}>
              <For each={links()}>{link => (
                <Row>
                  <Cell><b class="md-clip" title={link.design_name}>{link.design_name}</b></Cell>
                  <Cell label={props.translate('set_col_valid')}><Show when={link.expired} fallback={expiry(link)}><Status kind="bad">{expiry(link)}</Status></Show></Cell>
                  <Cell label={props.translate('set_col_views')}>{link.view_count}</Cell>
                  <Cell actions>
                    <Show when={!link.expired}>
                      <button class="md-btn small" onClick={() => copy(link.token)}>
                        <Icon name={copied() === link.token ? 'check' : 'link'} size={16} />{props.translate(copied() === link.token ? 'share_link_copied' : 'share_link_copy')}
                      </button>
                    </Show>
                    <button class="md-btn small quiet" onClick={() => link.expired ? remove(link) : setPending(link)}>{props.translate(link.expired ? 'btn_delete' : 'share_link_revoke')}</button>
                  </Cell>
                </Row>
              )}</For>
            </Table>
          </Show>
        </Show>
      </Section>
      <Show when={pending()}>
        {link => (
          <ConfirmDialog danger title={props.translate('set_link_revoke_title')} body={props.translate('set_link_revoke_body', { name: link().design_name })}
            confirmLabel={props.translate('share_link_revoke')}
            onCancel={() => setPending(null)}
            onConfirm={() => { const doomed = link(); setPending(null); remove(doomed) }} />
        )}
      </Show>
    </Show>
  )
}
