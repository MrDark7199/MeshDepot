import { For, Show, createSignal } from 'solid-js'
import { Icon } from '../Icon'
import { useI18n } from '../../i18n/index'
import { api } from '../../services/api'
import { AppliesAtOnce, Cell, ConfirmDialog, Field, Fields, Loading, Notice, Row, Section, Status, Table } from '../../settings/ui'
import { formatDate } from '../../utils/datetime'
import { errorKey } from '../../utils/errorMessage'

/**
 * API keys tab - access for clients that cannot hold a session cookie.
 *
 * The browser extension is the reason they exist: its requests to MeshDepot are
 * cross-site and the session cookie is SameSite=Strict, so it is not sent even
 * with MeshDepot open in the next tab.
 *
 * A created key is shown once and then never again. MeshDepot stores only its
 * hash, so there is nothing to show later; whoever loses one creates another.
 */
export function TabApiKeys(props: { translate: any; showToast: (message: string, variant?: string) => void }) {
  const { lang } = useI18n()
  const [keys, setKeys] = createSignal<any[]>([])
  const [loaded, setLoaded] = createSignal(false)
  const [loadError, setLoadError] = createSignal('')
  const [copied, setCopied] = createSignal(false)
  const [creating, setCreating] = createSignal(false)
  const [freshKey, setFreshKey] = createSignal('')
  const [name, setName] = createSignal('')
  // Days until the key stops working, as typed. Empty means never - which stays
  // possible for a client nobody will be there to renew, but is a decision
  // rather than the default: the plaintext lives in a browser profile, a file on
  // somebody's disk, and a key without an end turns a copied profile into a
  // permanent way in.
  const [lifetime, setLifetime] = createSignal('90')
  // The key being revoked, or null. Revoking cannot be undone - whatever holds
  // that key stops working the moment it happens, and there is no way to put it
  // back - so it is asked about first, like every other irreversible action here.
  const [pendingRevoke, setPendingRevoke] = createSignal<any>(null)

  const load = async () => {
    try {
      const answer = await api.apiKeys() as any
      setKeys(answer?.data || [])
      setLoadError('')
    } catch (failure: unknown) { setLoadError(props.translate(errorKey(failure))) }
    finally { setLoaded(true) }
  }
  load()

  const create = async () => {
    setCreating(true)
    try {
      // Anything that is not a positive number of days means no expiry.
      const days = Math.max(0, Math.floor(Number(lifetime().trim())) || 0)
      const answer = await api.createApiKey(
        name().trim() || props.translate('api_key_default_name'), days) as any
      // Held in a signal rather than re-fetched: this is the only moment the
      // plaintext exists anywhere outside the client that will use it.
      setFreshKey(answer?.data?.key || '')
      setName('')
      await load()
    } catch (failure: unknown) {
      props.showToast(props.translate(errorKey(failure)), 'error')
    } finally { setCreating(false) }
  }

  const revoke = async (id: number) => {
    try {
      await api.revokeApiKey(id)
      await load()
    } catch (failure: unknown) {
      props.showToast(props.translate(errorKey(failure)), 'error')
    }
  }

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(freshKey())
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch { window.prompt(props.translate('share_link_copy'), freshKey()) }
  }

  const expiry = (entry: any) => entry.expires_at ? formatDate(entry.expires_at, lang()) : props.translate('set_never')

  return (
    // Creating and revoking take effect at once. Without this, typing a name
    // earned a "you have unsaved changes" on the way out.
    <AppliesAtOnce>
      <Section title={props.translate('set_key_new')} hint={props.translate('set_key_new_hint')}>
        <Fields columns="minmax(0, 1fr) 160px auto">
          <Field label={props.translate('api_key_name_placeholder')} value={name()} placeholder={props.translate('api_key_default_name')}
            onInput={event => setName(event.currentTarget.value)} onKeyDown={event => { if (event.key === 'Enter' && !creating()) create() }} />
          <Field label={props.translate('set_key_valid')} unit={props.translate('unit_days')} inputmode="numeric" value={lifetime()}
            placeholder={props.translate('set_never')} onInput={event => setLifetime(event.currentTarget.value)} />
          <button class="md-btn primary" disabled={creating()} onClick={create}>{props.translate('api_key_create')}</button>
        </Fields>
        <p class="md-hint">{props.translate('set_key_days_hint')}</p>
        <Show when={freshKey()}>
          <div class="md-fresh-key" role="status">
            <b>{props.translate('set_key_once')}</b>
            <div>
              <code>{freshKey()}</code>
              <button class="md-btn" onClick={copy}><Icon name={copied() ? 'check' : 'link'} size={16} />{props.translate(copied() ? 'share_link_copied' : 'share_link_copy')}</button>
              <button class="md-btn quiet" onClick={() => setFreshKey('')}>{props.translate('api_key_hide')}</button>
            </div>
          </div>
        </Show>
      </Section>
      <Section wide title={props.translate('set_keys_yours')}>
        <Show when={loaded()} fallback={<Loading />}>
          <Show when={!loadError()} fallback={<Notice>{loadError()}</Notice>}>
          <Show when={keys().length} fallback={<p class="md-settings-none">{props.translate('set_keys_none')}</p>}>
            <Table columns="minmax(0, 1.5fr) minmax(0, .9fr) minmax(0, .9fr) minmax(0, .9fr) 92px"
              head={[props.translate('field_name'), props.translate('set_col_created'), props.translate('set_col_expires'), props.translate('set_col_last_used'), '']}>
              <For each={keys()}>{entry => (
                <Row>
                  <Cell><b class="md-clip" title={entry.name}>{entry.name}</b><p class="md-settings-code">{entry.prefix}…</p></Cell>
                  <Cell label={props.translate('set_col_created')}>{formatDate(entry.created_at, lang())}</Cell>
                  <Cell label={props.translate('set_col_expires')}>
                    <Show when={entry.expired} fallback={expiry(entry)}><Status kind="bad">{props.translate('api_key_expired')}, {expiry(entry)}</Status></Show>
                  </Cell>
                  <Cell label={props.translate('set_col_last_used')}>{entry.last_used_at ? formatDate(entry.last_used_at, lang()) : props.translate('api_key_never_used')}</Cell>
                  <Cell actions><button class="md-btn small quiet" onClick={() => setPendingRevoke(entry)}>{props.translate('api_key_revoke')}</button></Cell>
                </Row>
              )}</For>
            </Table>
          </Show>
          </Show>
        </Show>
      </Section>

      <Show when={pendingRevoke()}>
        {entry => (
          <ConfirmDialog danger title={props.translate('api_key_revoke_title')}
            body={props.translate('api_key_revoke_body').replace('{name}', entry().name)}
            confirmLabel={props.translate('api_key_revoke')}
            onCancel={() => setPendingRevoke(null)}
            onConfirm={() => { const id = entry().id; setPendingRevoke(null); revoke(id) }} />
        )}
      </Show>
    </AppliesAtOnce>
  )
}
