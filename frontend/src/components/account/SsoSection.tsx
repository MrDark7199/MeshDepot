import { Show, createSignal } from 'solid-js'
import { useI18n } from '../../i18n/index'
import { api } from '../../services/api'
import { Actions, AppliesAtOnce, ConfirmDialog, Field, Notice, Section } from '../../settings/ui'
import type { OwnSso } from '../../types'
import { formatDate } from '../../utils/datetime'
import { errorKey } from '../../utils/errorMessage'
import { ssoReturn } from '../../utils/ssoReturn'

/** Connects the own account to the single sign-on provider, or takes that back. */
export function SsoSection(props: { userId: string; sso: OwnSso; showToast: (message: string, variant?: string) => void; onChanged: () => void }) {
  const { translate, lang } = useI18n()
  const [password, setPassword] = createSignal('')
  const [visible, setVisible] = createSignal(false)
  const [busy, setBusy] = createSignal(false)
  const [asking, setAsking] = createSignal(false)
  const [error, setError] = createSignal(ssoReturn.error ? translate(ssoReturn.error) : '')
  // Said once: coming back to this tab later is no new failure.
  ssoReturn.error = ''
  const name = () => props.sso.name

  const connect = async () => {
    if (busy()) return
    if (props.sso.has_password && !password()) { setError(translate('validation.current_password')); return }
    setBusy(true); setError('')
    try {
      const response = await api.linkSso(props.userId, password())
      window.location.assign(response.data.url)
    } catch (failure: unknown) { setError(translate(errorKey(failure))) }
    finally { setBusy(false) }
  }

  const disconnect = async () => {
    setBusy(true); setError('')
    try {
      await api.unlinkSso(props.userId)
      props.showToast(translate('set_sso_disconnected'))
      props.onChanged()
    } catch (failure: unknown) { setError(translate(errorKey(failure))) }
    finally { setBusy(false); setAsking(false) }
  }

  return (
    <AppliesAtOnce>
      <Section title={name()} hint={translate('set_sso_own_hint', { name: name() })}>
        <Show when={props.sso.linked} fallback={
          <>
            <Show when={props.sso.has_password}>
              <div class="md-settings-narrow md-sso-password">
                <Field label={translate('set_password_current')} autocomplete="current-password" secret={[visible, setVisible]}
                  value={password()} onInput={event => setPassword(event.currentTarget.value)} onKeyDown={event => { if (event.key === 'Enter') connect() }} />
              </div>
            </Show>
            <Actions><button class="md-btn" disabled={busy()} onClick={connect}>{translate('set_sso_connect', { name: name() })}</button></Actions>
          </>
        }>
          <p class="md-sso-state">
            <Show when={props.sso.email} fallback={translate('set_sso_connected', { date: formatDate(props.sso.linked_at, lang()) })}>
              {translate('set_sso_connected_as', { email: props.sso.email, date: formatDate(props.sso.linked_at, lang()) })}
            </Show>
          </p>
          <Show when={props.sso.can_unlink} fallback={<p class="md-hint">{translate('error.sso_only_way_in')}</p>}>
            <Actions><button class="md-btn" disabled={busy()} onClick={() => setAsking(true)}>{translate('set_sso_disconnect')}</button></Actions>
          </Show>
        </Show>
        <div class="md-settings-result"><Notice>{error()}</Notice></div>
      </Section>
      <Show when={asking()}>
        <ConfirmDialog title={translate('set_sso_disconnect_title', { name: name() })} body={translate('set_sso_disconnect_body', { name: name() })}
          confirmLabel={translate('set_sso_disconnect')} busy={busy()} onCancel={() => setAsking(false)} onConfirm={disconnect} />
      </Show>
    </AppliesAtOnce>
  )
}
