import { Index, Show, createSignal } from 'solid-js'
import { Icon } from '../components/Icon'
import { Logo, LogoMark } from '../components/Logo'
import { isNarrow } from '../hooks/useNarrow'
import { useI18n } from '../i18n/index'
import { api } from '../services/api'
import { useAuth } from '../services/AuthContext'
import { useTheme } from '../ThemeContext'
import type { SsoInfo } from '../types'
import { ssoReturn } from '../utils/ssoReturn'
import '../public/public.css'

const CODE_LENGTH = 6

export default function LoginPage() {
  const { login, totpVerify } = useAuth()
  const { translate }         = useI18n()
  const { layout }            = useTheme()
  const [identifier, setIdentifier] = createSignal('')
  const [password, setPassword]     = createSignal('')
  const [showPw, setShowPw]         = createSignal(false)
  const [remember, setRemember]     = createSignal(false)
  const [error, setError]           = createSignal(ssoReturn.error ? translate(ssoReturn.error) : '')
  // Said here, so the settings do not repeat it after the sign-in.
  ssoReturn.error = ''
  const [loading, setLoading]       = createSignal(false)

  // The second step, only for accounts with two-factor sign-in. The token the
  // server hands out for it stands for the password that was just accepted.
  const [pendingToken, setPendingToken] = createSignal('')
  const [code, setCode]                 = createSignal('')
  const codeStep = () => !!pendingToken()

  // What the server offers. Nothing is drawn until that is known, or the form
  // would jump; without an answer it is the password form.
  const [sso, setSso] = createSignal<SsoInfo>()
  api.ssoInfo().then(response => setSso(response.data)).catch(() => setSso({ enabled: false, name: '', password_login: true }))
  // Passwords may be reserved for administrators, who then ask for the form.
  const [askedForPassword, setAskedForPassword] = createSignal(false)
  const passwordForm = () => !!sso()?.password_login || askedForPassword()

  let codeField: HTMLInputElement | undefined

  /** The server answers with a key; anything else is shown as it came. */
  const showFailure = (failure: unknown) => {
    const message = failure instanceof Error ? failure.message : ''
    const translated = message && translate(message)
    setError(translated || translate('signin_failed'))
  }

  const submitPassword = async () => {
    if (loading()) return
    if (!identifier() || !password()) { setError(translate('error.credentials_required')); return }
    setError(''); setLoading(true)
    try {
      const response = await login(identifier(), password(), remember())
      if (response.totp_required && response.pending_token) {
        setPendingToken(response.pending_token)
        codeField?.focus()
      }
    } catch (failure: unknown) { showFailure(failure) }
    finally { setLoading(false) }
  }

  const submitCode = async () => {
    if (loading() || code().length !== CODE_LENGTH) return
    setError(''); setLoading(true)
    try { await totpVerify(pendingToken(), code(), remember()) }
    catch (failure: unknown) { showFailure(failure); setCode(''); codeField?.focus() }
    finally { setLoading(false) }
  }

  const back = () => { setPendingToken(''); setCode(''); setError('') }

  // Not on a phone, where the keyboard would cover half of the page unasked.
  const focusName = (element: HTMLInputElement) => { if (!isNarrow()) queueMicrotask(() => element.focus()) }

  // Counts for both ways in, so it stays when the form goes.
  const rememberBox = () => (
    <label class="md-check">
      <input type="checkbox" checked={remember()} onChange={event => setRemember(event.currentTarget.checked)} />
      <span>{translate('signin_remember')}</span>
    </label>
  )

  return (
    <div class="md-login">
      <main class="md-login-card">
        <div class="md-login-brand"><Logo size={layout() === 'ink' ? 52 : 30} /></div>
        <div class="md-login-body">
          <h1 class="md-h1">{translate(codeStep() ? 'signin_code_title' : 'signin_title')}</h1>
          <Show when={codeStep()}><p class="md-login-hint" id="md-code-hint">{translate('signin_code_hint')}</p></Show>
          <Show when={error()}>
            <p class="md-login-error" role="alert"><Icon name="alert" /><span>{error()}</span></p>
          </Show>
          <Show when={sso()}>
            <Show when={codeStep()} fallback={
              <>
                <Show when={passwordForm()}>
                  <form onSubmit={event => { event.preventDefault(); submitPassword() }}>
                    <div>
                      <label class="md-label" for="md-login-name">{translate('signin_name')}</label>
                      <input ref={focusName} id="md-login-name" class="md-input" type="text" value={identifier()} autocomplete="username"
                        autocapitalize="off" spellcheck={false} onInput={event => setIdentifier(event.currentTarget.value)} />
                    </div>
                    <div>
                      <label class="md-label" for="md-login-password">{translate('signin_password')}</label>
                      <div class="md-login-password">
                        <input id="md-login-password" class="md-input" type={showPw() ? 'text' : 'password'} value={password()}
                          autocomplete="current-password" onInput={event => setPassword(event.currentTarget.value)} />
                        <button type="button" aria-label={translate(showPw() ? 'signin_hide' : 'signin_show')} onClick={() => setShowPw(shown => !shown)}>
                          <Icon name={showPw() ? 'eyeOff' : 'eye'} />
                        </button>
                      </div>
                    </div>
                    {rememberBox()}
                    <button type="submit" class="md-btn primary" disabled={loading()}>{translate(loading() ? 'signin_busy' : 'signin_submit')}</button>
                  </form>
                </Show>
                <Show when={sso()!.enabled}>
                  <div class="md-login-sso">
                    <Show when={passwordForm()} fallback={rememberBox()}>
                      <p class="md-login-or"><span>{translate('signin_or')}</span></p>
                    </Show>
                    {/* A link: the browser itself has to go to the provider. */}
                    <a class="md-btn" classList={{ primary: !passwordForm() }} href={api.ssoLoginUrl(remember())}>{translate('signin_sso', { name: sso()!.name })}</a>
                    <Show when={!passwordForm()}>
                      <button type="button" class="md-btn quiet" onClick={() => setAskedForPassword(true)}>{translate('signin_admin_password')}</button>
                    </Show>
                  </div>
                </Show>
              </>
            }>
              <form onSubmit={event => { event.preventDefault(); submitCode() }}>
                {/* One real field under six drawn boxes: pasting, the keyboard's
                    code suggestion and screen readers all work as in any field. */}
                <div class="md-code">
                  <input ref={element => { codeField = element; queueMicrotask(() => element.focus()) }} type="text" inputmode="numeric" autocomplete="one-time-code"
                    aria-label={translate('signin_code_label')} aria-describedby="md-code-hint" value={code()}
                    onInput={event => {
                      setCode(event.currentTarget.value.replace(/\D/g, '').slice(0, CODE_LENGTH))
                      event.currentTarget.value = code()
                    }} />
                  <Index each={Array.from({ length: CODE_LENGTH })}>{(_, index) => (
                    <span aria-hidden="true" classList={{ on: index === Math.min(code().length, CODE_LENGTH - 1) }}>{code()[index] ?? ''}</span>
                  )}</Index>
                </div>
                <button type="submit" class="md-btn primary" disabled={loading() || code().length !== CODE_LENGTH}>
                  {translate(loading() ? 'signin_code_busy' : 'signin_code_submit')}
                </button>
                <button type="button" class="md-btn quiet" onClick={back}><Icon name="chevronLeft" />{translate('signin_back')}</button>
              </form>
            </Show>
          </Show>
        </div>
      </main>
      <Show when={layout() === 'workspace' || layout() === 'gallery'}>
        <div class="md-login-side" aria-hidden="true"><LogoMark size={280} /></div>
      </Show>
    </div>
  )
}
