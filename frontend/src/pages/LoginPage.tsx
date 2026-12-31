import { For, Match, Show, Switch, createSignal } from 'solid-js'
import { CODE_LENGTH, CodeField } from '../components/CodeField'
import { Icon } from '../components/Icon'
import { Logo, LogoMark } from '../components/Logo'
import { isNarrow } from '../hooks/useNarrow'
import { useI18n } from '../i18n/index'
import { api } from '../services/api'
import { useAuth } from '../services/AuthContext'
import { useTheme } from '../ThemeContext'
import type { SecondStep, SsoInfo, User } from '../types'
import { confirmWithPasskey, passkeysPossible, signInWithPasskey } from '../utils/passkeys'
import { ssoReturn } from '../utils/ssoReturn'
import '../public/public.css'

type Step = 'passkey' | 'totp' | 'recovery'

const STEP_TITLE = { passkey: 'signin_passkey_title', totp: 'signin_code_title', recovery: 'signin_recovery_title' }
const STEP_HINT = { passkey: 'signin_passkey_hint', totp: 'signin_code_hint', recovery: 'signin_recovery_hint' }
const STEP_SWITCH = { passkey: 'signin_use_passkey', totp: 'signin_use_code', recovery: 'signin_use_recovery' }

export default function LoginPage() {
  const { login, signedIn } = useAuth()
  const { translate, lang }   = useI18n()
  const { layout }            = useTheme()
  const [identifier, setIdentifier] = createSignal('')
  const [password, setPassword]     = createSignal('')
  const [showPw, setShowPw]         = createSignal(false)
  const [remember, setRemember]     = createSignal(false)
  const [error, setError]           = createSignal(ssoReturn.error ? translate(ssoReturn.error) : '')
  // Said here, so the settings do not repeat it after the sign-in.
  ssoReturn.error = ''
  const [loading, setLoading]       = createSignal(false)

  // The second step, only for accounts with a second factor. The token the
  // server hands out for it stands for the password that was just accepted.
  const [pending, setPending] = createSignal<SecondStep>()
  const [step, setStep]       = createSignal<Step>('totp')
  const [code, setCode]       = createSignal('')
  const steps = (): Step[] => [...pending()?.methods ?? [], 'recovery']

  const openSecondStep = (next: SecondStep) => {
    setCode(''); setPending(next)
    // A passkey first, unless it cannot work here and there is something else.
    const usable = next.methods.filter(method => method !== 'passkey' || passkeysPossible())
    setStep(usable[0] ?? 'recovery')
    if (!usable.length) setError(translate('error.passkey_unavailable'))
  }
  const useStep = (next: Step) => { setStep(next); setCode(''); setError('') }

  // Back from single sign-on, for a member who wants the own factor as well.
  if (ssoReturn.secondFactor) {
    ssoReturn.secondFactor = false
    api.secondStep()
      .then(response => { setRemember(!!response.data.remember); openSecondStep(response.data) })
      .catch((failure: unknown) => showFailure(failure))
  }

  // What the server offers. Nothing is drawn until that is known, or the form
  // would jump; without an answer it is the password form.
  const [sso, setSso] = createSignal<SsoInfo>()
  api.ssoInfo().then(response => setSso(response.data)).catch(() => setSso({ enabled: false, name: '', password_login: true, passkeys: false }))
  // Passwords may be reserved for administrators, who then ask for the form.
  const [askedForPassword, setAskedForPassword] = createSignal(false)
  const setup = () => !!sso()?.setup
  const passwordForm = () => setup() || !!sso()?.password_login || askedForPassword()
  // Goes with the password: where that is for administrators only, so is this.
  const passkeyButton = () => !setup() && passwordForm() && !!sso()?.passkeys && passkeysPossible()

  let codeField: HTMLInputElement | undefined

  /** The server answers with a key; anything else is shown as it came. */
  const showFailure = (failure: unknown) => {
    const message = failure instanceof Error ? failure.message : ''
    const translated = message && translate(message)
    setError(translated || translate('signin_failed'))
  }

  const run = async (attempt: () => Promise<User | SecondStep | undefined>) => {
    if (loading()) return
    setError(''); setLoading(true)
    try {
      const answer = await attempt()
      if (!answer) return
      if ('pending_token' in answer) openSecondStep(answer)
      else signedIn(answer, remember())
    } catch (failure: unknown) { showFailure(failure); setCode(''); codeField?.focus() }
    finally { setLoading(false) }
  }

  const submitPassword = () => {
    if (!identifier() || !password()) { setError(translate('error.credentials_required')); return }
    run(() => login(identifier(), password(), remember()))
  }
  const submitSetup = () => {
    if (!identifier().trim()) { setError(translate('error.name_required')); return }
    if (password().length < 8) { setError(translate('error.password_too_short')); return }
    run(async () => {
      try { return (await api.setup({ name: identifier(), password: password(), language: lang(), remember: remember() })).data }
      catch (failure: unknown) {
        // Somebody else was faster, so what is left is signing in.
        if (failure instanceof Error && failure.message === 'error.setup_done') setSso({ ...sso()!, setup: false })
        throw failure
      }
    })
  }
  const submitPasskey = () => run(() => signInWithPasskey(remember()))
  const submitStep = () => {
    const token = pending()!.pending_token
    const answer = { pending_token: token, code: code(), remember: remember() }
    if (step() === 'passkey') run(() => confirmWithPasskey(token, remember()))
    else if (step() === 'recovery') { if (code().trim()) run(async () => (await api.recoveryVerify(answer)).data) }
    else if (code().length === CODE_LENGTH) run(async () => (await api.totpVerify(answer)).data)
  }

  const back = () => { setPending(undefined); setCode(''); setError('') }

  // Not on a phone, where the keyboard would cover half of the page unasked.
  const focusName = (element: HTMLInputElement) => { if (!isNarrow()) queueMicrotask(() => element.focus()) }

  const focusCode = (element: HTMLInputElement) => { codeField = element; queueMicrotask(() => element.focus()) }

  // Counts for every way in, so it stays when the form goes.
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
          <Show when={sso()}><h1 class="md-h1">{translate(pending() ? STEP_TITLE[step()] : setup() ? 'setup_title' : 'signin_title')}</h1></Show>
          <Show when={setup()}><p class="md-login-hint">{translate('setup_hint')}</p></Show>
          <Show when={pending()}><p class="md-login-hint" id="md-code-hint">{translate(STEP_HINT[step()])}</p></Show>
          <Show when={error()}>
            <p class="md-login-error" role="alert"><Icon name="alert" /><span>{error()}</span></p>
          </Show>
          <Show when={sso()}>
            <Show when={pending()} fallback={
              <>
                <Show when={passwordForm()}>
                  <form onSubmit={event => { event.preventDefault(); setup() ? submitSetup() : submitPassword() }}>
                    <div>
                      <label class="md-label" for="md-login-name">{translate(setup() ? 'setup_name' : 'signin_name')}</label>
                      <input ref={focusName} id="md-login-name" class="md-input" type="text" value={identifier()} autocomplete="username"
                        autocapitalize="off" spellcheck={false} onInput={event => setIdentifier(event.currentTarget.value)} />
                    </div>
                    <div>
                      <label class="md-label" for="md-login-password">{translate('signin_password')}</label>
                      <div class="md-login-password">
                        <input id="md-login-password" class="md-input" type={showPw() ? 'text' : 'password'} value={password()}
                          autocomplete={setup() ? 'new-password' : 'current-password'} aria-describedby={setup() ? 'md-login-rule' : undefined} onInput={event => setPassword(event.currentTarget.value)} />
                        <button type="button" aria-label={translate(showPw() ? 'signin_hide' : 'signin_show')} onClick={() => setShowPw(shown => !shown)}>
                          <Icon name={showPw() ? 'eyeOff' : 'eye'} />
                        </button>
                      </div>
                      <Show when={setup()}><p class="md-hint md-login-rule" id="md-login-rule">{translate('set_password_rule')}</p></Show>
                    </div>
                    {rememberBox()}
                    <button type="submit" class="md-btn primary" disabled={loading()}>{translate(setup() ? 'setup_submit' : loading() ? 'signin_busy' : 'signin_submit')}</button>
                  </form>
                </Show>
                <Show when={passkeyButton()}>
                  <div class="md-login-sso">
                    <p class="md-login-or"><span>{translate('signin_or')}</span></p>
                    <button type="button" class="md-btn" disabled={loading()} onClick={submitPasskey}><Icon name="key" />{translate('signin_passkey')}</button>
                  </div>
                </Show>
                <Show when={sso()!.enabled && !setup()}>
                  <div class="md-login-sso">
                    <Show when={passwordForm()} fallback={rememberBox()}>
                      <Show when={!passkeyButton()}><p class="md-login-or"><span>{translate('signin_or')}</span></p></Show>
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
              <form onSubmit={event => { event.preventDefault(); submitStep() }}>
                <Switch>
                  <Match when={step() === 'totp'}>
                    <CodeField value={code()} onInput={setCode} describedBy="md-code-hint" ref={focusCode} />
                  </Match>
                  <Match when={step() === 'recovery'}>
                    <div>
                      <label class="md-label" for="md-login-recovery">{translate('signin_recovery_label')}</label>
                      <input ref={focusCode} id="md-login-recovery" class="md-input code" type="text" autocomplete="off" autocapitalize="characters" spellcheck={false}
                        aria-describedby="md-code-hint" value={code()} onInput={event => setCode(event.currentTarget.value)} />
                    </div>
                  </Match>
                </Switch>
                <button type="submit" class="md-btn primary" disabled={loading() || (step() === 'totp' && code().length !== CODE_LENGTH)}>
                  {translate(loading() ? 'signin_code_busy' : step() === 'passkey' ? 'signin_use_passkey' : 'signin_code_submit')}
                </button>
                <div class="md-login-more">
                  <For each={steps().filter(other => other !== step())}>{other => (
                    <button type="button" class="md-btn quiet" disabled={loading() || (other === 'passkey' && !passkeysPossible())} onClick={() => useStep(other)}>{translate(STEP_SWITCH[other])}</button>
                  )}</For>
                  <button type="button" class="md-btn quiet" onClick={back}><Icon name="chevronLeft" />{translate('signin_back')}</button>
                </div>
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
