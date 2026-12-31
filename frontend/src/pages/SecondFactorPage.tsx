import { Match, Show, Switch, createSignal } from 'solid-js'
import { Icon } from '../components/Icon'
import { Logo, LogoMark } from '../components/Logo'
import { RecoveryCodes, SetUpFactor } from '../components/secondfactor/SetUpFactor'
import { useI18n } from '../i18n/index'
import { api } from '../services/api'
import { useAuth } from '../services/AuthContext'
import { Loading, Notice } from '../settings/ui'
import { useTheme } from '../ThemeContext'
import type { OwnSecurity, SecondFactorMethod } from '../types'
import { errorKey } from '../utils/errorMessage'
import { passkeysPossible } from '../utils/passkeys'
import '../public/public.css'

/**
 * Where an account without a second factor ends up while the server demands one.
 * Which of the allowed ones it will be is up to the member; the way out is
 * signing out.
 */
export default function SecondFactorPage(props: { onDone: () => void }) {
  const { translate } = useI18n()
  const { layout } = useTheme()
  const { logout } = useAuth()
  const [security, setSecurity] = createSignal<OwnSecurity>()
  const [error, setError] = createSignal('')
  const [method, setMethod] = createSignal<SecondFactorMethod>()
  const [codes, setCodes] = createSignal<string[]>()
  api.ownSecurity().then(response => setSecurity(response.data)).catch((failure: unknown) => setError(translate(errorKey(failure))))

  const title = () => codes() ? 'factor_codes' : method() === 'totp' ? 'factor_totp' : method() === 'passkey' ? 'factor_passkey' : 'factor_required_title'

  return (
    <div class="md-login">
      <main class="md-login-card">
        <div class="md-login-brand"><Logo size={layout() === 'ink' ? 52 : 30} /></div>
        <div class="md-login-body">
          <h1 class="md-h1">{translate(title())}</h1>
          <Notice>{error()}</Notice>
          <Show when={security()} fallback={<Show when={!error()}><Loading /></Show>}>{own => (
            <Switch fallback={
              <>
                <p class="md-login-hint">{translate('factor_required_hint')}</p>
                <div class="md-factor-choice">
                  <Show when={own().allowed.passkeys}>
                    <button disabled={!passkeysPossible()} onClick={() => setMethod('passkey')}>
                      <Icon name="key" size={22} /><b>{translate('factor_passkey')}</b>
                      <span>{translate(passkeysPossible() ? 'factor_passkey_what' : 'factor_passkey_impossible')}</span>
                    </button>
                  </Show>
                  <Show when={own().allowed.totp}>
                    <button onClick={() => setMethod('totp')}>
                      <Icon name="clock" size={22} /><b>{translate('factor_totp')}</b><span>{translate('factor_totp_what')}</span>
                    </button>
                  </Show>
                </div>
              </>
            }>
              <Match when={codes()}>{list => <RecoveryCodes codes={list()} onDone={props.onDone} />}</Match>
              <Match when={method()} keyed>{chosen => (
                <SetUpFactor method={chosen} confirm={own().confirm_adding} onCancel={() => setMethod(undefined)}
                  onDone={list => list.length ? setCodes(list) : props.onDone()} />
              )}</Match>
            </Switch>
          )}</Show>
          <Show when={!method() && !codes()}>
            <button class="md-btn quiet md-factor-leave" onClick={logout}><Icon name="logout" />{translate('btn_sign_out')}</button>
          </Show>
        </div>
      </main>
      <Show when={layout() === 'workspace' || layout() === 'gallery'}>
        <div class="md-login-side" aria-hidden="true"><LogoMark size={280} /></div>
      </Show>
    </div>
  )
}
