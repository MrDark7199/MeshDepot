import { For, Show, createSignal } from 'solid-js'
import { useI18n } from '../../i18n/index'
import { api } from '../../services/api'
import { Actions, AppliesAtOnce, Dialog, Field, Notice, Section, Status, SwitchRow } from '../../settings/ui'
import type { OwnSecurity, OwnSso, Passkey, SecondFactorMethod } from '../../types'
import { formatDate } from '../../utils/datetime'
import { errorKey } from '../../utils/errorMessage'
import { passkeysPossible } from '../../utils/passkeys'
import { RecoveryCodes, SetUpFactor } from '../secondfactor/SetUpFactor'

/** Something that takes protection away, or replaces it, and so asks who is there. */
interface Question {
  title: string
  body: string
  label: string
  danger?: boolean
  run: (password: string) => Promise<unknown>
}

function PasswordDialog(props: { question: Question; hasPassword: boolean; onClose: () => void }) {
  const { translate } = useI18n()
  const [password, setPassword] = createSignal('')
  const [visible, setVisible] = createSignal(false)
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal('')
  const confirm = async () => {
    if (busy()) return
    if (props.hasPassword && !password()) { setError(translate('validation.current_password')); return }
    setBusy(true); setError('')
    try { await props.question.run(password()); props.onClose() }
    catch (failure: unknown) { setError(translate(errorKey(failure))) }
    finally { setBusy(false) }
  }
  return (
    <Dialog alert title={props.question.title} onClose={props.onClose}>
      <form class="md-factor" onSubmit={event => { event.preventDefault(); confirm() }}>
        <p>{props.question.body}</p>
        <Notice>{error()}</Notice>
        <Show when={props.hasPassword}>
          <Field label={translate('set_password_current')} autocomplete="current-password" secret={[visible, setVisible]}
            value={password()} onInput={event => setPassword(event.currentTarget.value)} />
        </Show>
        <div class="md-dialog-actions">
          <button type="button" class="md-btn" onClick={props.onClose}>{translate('btn_cancel')}</button>
          <button type="submit" class={`md-btn ${props.question.danger ? 'danger' : 'primary'}`} disabled={busy()}>{props.question.label}</button>
        </div>
      </form>
    </Dialog>
  )
}

/** The own second factors: authenticator app, passkeys, and the codes for when both are gone. */
export function SecondFactorSection(props: { sso: OwnSso | null; showToast: (message: string, variant?: string) => void }) {
  const { translate, lang } = useI18n()
  const [own, setOwn] = createSignal<OwnSecurity>()
  const [loadError, setLoadError] = createSignal('')
  const [adding, setAdding] = createSignal<SecondFactorMethod>()
  const [codes, setCodes] = createSignal<string[]>()
  const [question, setQuestion] = createSignal<Question>()
  const [switching, setSwitching] = createSignal(false)

  const load = () => api.ownSecurity().then(response => { setOwn(response.data); setLoadError('') })
    .catch((failure: unknown) => { setLoadError(translate(errorKey(failure))) })
  load()

  const done = (message: string) => { props.showToast(translate(message)); return load() }
  const added = (list: string[]) => {
    const passkey = adding() === 'passkey'
    setAdding(undefined)
    if (list.length) setCodes(list)
    done(passkey ? 'factor_passkey_added' : 'factor_totp_on')
  }

  const removeTotp = () => setQuestion({
    title: translate('factor_totp_remove_title'), body: translate('factor_totp_remove_body'), label: translate('btn_remove'), danger: true,
    run: async password => { await api.totpDisable({ password }); await done('factor_totp_off') },
  })
  const removePasskey = (passkey: Passkey) => setQuestion({
    title: translate('factor_passkey_remove_title', { name: passkey.name }), body: translate('factor_passkey_remove_body'), label: translate('btn_remove'), danger: true,
    run: async password => { await api.passkeyDelete(passkey.id, password); await done('factor_passkey_removed') },
  })
  const renewCodes = () => setQuestion({
    title: translate('factor_codes_renew_title'), body: translate('factor_codes_renew_body'), label: translate('factor_codes_renew'),
    run: async password => { setCodes((await api.renewRecoveryCodes(password)).data.recovery_codes); await load() },
  })
  const setAfterSso = async (enabled: boolean) => {
    if (!enabled) {
      setQuestion({
        title: translate('factor_after_sso_off_title'), body: translate('factor_after_sso_off_body', { name: props.sso!.name }), label: translate('factor_switch_off'),
        run: async password => { await api.setAfterSso(false, password); await done('toast_settings_saved') },
      })
      return
    }
    setSwitching(true)
    try { await api.setAfterSso(true); await done('toast_settings_saved') }
    catch (failure: unknown) { props.showToast(translate(errorKey(failure)), 'error') }
    finally { setSwitching(false) }
  }

  const details = (passkey: Passkey) => [
    passkey.address,
    translate('factor_passkey_created', { date: formatDate(passkey.created_at, lang()) }),
    passkey.last_used_at && translate('factor_passkey_used', { date: formatDate(passkey.last_used_at, lang()) }),
  ].filter(Boolean).join(' · ')

  return (
    <AppliesAtOnce>
      <Notice>{loadError()}</Notice>
      <Show when={own()}>{state => (
        <>
          <Show when={state().allowed.passkeys || state().passkeys.length}>
            <Section title={translate('factor_passkeys')} hint={translate('factor_passkeys_hint')}>
              <Show when={!state().allowed.passkeys}><Notice kind="info">{translate('factor_not_allowed')}</Notice></Show>
              <Show when={state().passkeys.length}>
                <ul class="md-passkeys">
                  <For each={state().passkeys}>{passkey => (
                    <li>
                      <div><b>{passkey.name}</b><p class="md-hint">{details(passkey)}</p></div>
                      <button class="md-btn small" aria-label={`${translate('btn_remove')}: ${passkey.name}`} onClick={() => removePasskey(passkey)}>{translate('btn_remove')}</button>
                    </li>
                  )}</For>
                </ul>
              </Show>
              <Show when={state().allowed.passkeys}>
                <Show when={passkeysPossible()} fallback={<p class="md-hint after">{translate('factor_passkey_impossible')}</p>}>
                  <Actions><button class="md-btn" onClick={() => setAdding('passkey')}>{translate('factor_passkey_add')}</button></Actions>
                </Show>
              </Show>
            </Section>
          </Show>
          <Show when={state().allowed.totp || state().totp_enabled}>
            <Section title={translate('factor_totp')} hint={translate('factor_totp_hint')}>
              <Show when={!state().allowed.totp}><Notice kind="info">{translate('factor_not_allowed')}</Notice></Show>
              <Show when={state().allowed.totp}>
                <Status kind={state().totp_enabled ? 'ok' : ''}>{translate(state().totp_enabled ? 'factor_on' : 'factor_off')}</Status>
              </Show>
              <Actions>
                <Show when={state().allowed.totp}>
                  <button class="md-btn" onClick={() => setAdding('totp')}>{translate(state().totp_enabled ? 'factor_totp_again' : 'factor_totp_start')}</button>
                </Show>
                <Show when={state().totp_enabled}><button class="md-btn quiet danger" onClick={removeTotp}>{translate('btn_remove')}</button></Show>
              </Actions>
            </Section>
          </Show>
          <Show when={state().totp_enabled || state().passkeys.length}>
            <Section title={translate('factor_codes')} hint={translate('factor_codes_section_hint')}>
              <Status kind={state().recovery_codes > 3 ? 'ok' : 'warn'}>{translate('factor_codes_left', { count: state().recovery_codes })}</Status>
              <Actions><button class="md-btn" onClick={renewCodes}>{translate('factor_codes_renew')}</button></Actions>
            </Section>
            <Show when={props.sso?.enabled && props.sso.linked}>
              <Section title={translate('factor_after_sso_title', { name: props.sso!.name })}>
                <SwitchRow label={translate('factor_after_sso')} hint={translate('factor_after_sso_hint', { name: props.sso!.name })}
                  checked={state().after_sso} disabled={switching()} onChange={setAfterSso} />
              </Section>
            </Show>
          </Show>
        </>
      )}</Show>
      <Show when={adding()} keyed>{method => (
        <Dialog title={translate(method === 'passkey' ? 'factor_passkey_add' : 'factor_totp')} onClose={() => setAdding(undefined)}>
          <SetUpFactor method={method} confirm={own()!.confirm_adding} onCancel={() => setAdding(undefined)} onDone={added} />
        </Dialog>
      )}</Show>
      <Show when={question()} keyed>{asked => <PasswordDialog question={asked} hasPassword={own()!.has_password} onClose={() => setQuestion(undefined)} />}</Show>
      {/* Only its own button closes this one: the codes are not shown again. */}
      <Show when={codes()} keyed>{list => (
        <Dialog title={translate('factor_codes')}><RecoveryCodes codes={list} onDone={() => setCodes(undefined)} /></Dialog>
      )}</Show>
    </AppliesAtOnce>
  )
}
