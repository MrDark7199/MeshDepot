import { For, Show, createSignal } from 'solid-js'
import { encode } from 'uqr'
import { useI18n } from '../../i18n/index'
import { api } from '../../services/api'
import { Field, Notice } from '../../settings/ui'
import type { SecondFactorMethod } from '../../types'
import { errorKey } from '../../utils/errorMessage'
import { addPasskey, deviceName } from '../../utils/passkeys'
import { CODE_LENGTH, CodeField } from '../CodeField'
import './factors.css'

/** The address an authenticator app reads, as a picture. */
function QrCode(props: { text: string }) {
  const { translate } = useI18n()
  const code = () => encode(props.text, { border: 0 })
  const path = () => code().data.flatMap((row, y) => row.map((dark, x) => dark ? `M${x} ${y}h1v1h-1z` : '')).join('')
  return (
    <svg class="md-qr" viewBox={`0 0 ${code().size} ${code().size}`} shape-rendering="crispEdges" role="img" aria-label={translate('factor_qr')}><path d={path()} /></svg>
  )
}

interface SetUpProps {
  method: SecondFactorMethod
  /** Whether the server wants the password first. */
  confirm: boolean
  /** With the recovery codes, when this was the first factor. */
  onDone: (codes: string[]) => void
  onCancel: () => void
}

/** Sets up one factor, step by step. Fits into a dialog and onto a page. */
export function SetUpFactor(props: SetUpProps) {
  const { translate } = useI18n()
  const [password, setPassword] = createSignal('')
  const [visible, setVisible] = createSignal(false)
  const [name, setName] = createSignal(deviceName())
  const [setup, setSetup] = createSignal<{ secret: string; uri: string }>()
  const [code, setCode] = createSignal('')
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal('')
  let codeInput: HTMLInputElement | undefined
  const passkey = () => props.method === 'passkey'

  const run = async (step: () => Promise<void>) => {
    if (busy()) return
    if (props.confirm && !password()) { setError(translate('validation.current_password')); return }
    setBusy(true); setError('')
    try { await step() }
    catch (failure: unknown) { setError(translate(errorKey(failure))); setCode(''); codeInput?.focus() }
    finally { setBusy(false) }
  }
  const begin = () => run(async () => { setSetup((await api.totpSetup(password())).data) })
  const submit = () => {
    if (passkey()) return run(async () => props.onDone(await addPasskey(name(), password())))
    if (!setup()) return begin()
    if (code().length === CODE_LENGTH) return run(async () => props.onDone((await api.totpEnable({ code: code() })).data.recovery_codes))
  }
  // Nothing to ask first: straight to the picture.
  if (!passkey() && !props.confirm) begin()

  return (
    <form class="md-factor" onSubmit={event => { event.preventDefault(); submit() }}>
      <Notice>{error()}</Notice>
      <Show when={passkey()}><p>{translate('factor_passkey_how')}</p></Show>
      <Show when={props.confirm && !setup()}>
        <Field label={translate('set_password_current')} autocomplete="current-password" secret={[visible, setVisible]}
          value={password()} onInput={event => setPassword(event.currentTarget.value)} />
      </Show>
      <Show when={passkey()}>
        <Field label={translate('factor_passkey_name')} hint={translate('factor_passkey_name_hint')} autocomplete="off" maxLength={64}
          value={name()} onInput={event => setName(event.currentTarget.value)} />
      </Show>
      <Show when={setup()}>{data => (
        <>
          <p>{translate('factor_totp_scan')}</p>
          <QrCode text={data().uri} />
          <details><summary>{translate('factor_totp_manual')}</summary><code>{data().secret.replace(/(.{4})(?=.)/g, '$1 ')}</code></details>
          <p id="md-factor-code">{translate('factor_totp_code')}</p>
          <CodeField value={code()} onInput={setCode} describedBy="md-factor-code" ref={element => { codeInput = element; queueMicrotask(() => codeInput?.focus({ preventScroll: true })) }} />
        </>
      )}</Show>
      <div class="md-dialog-actions">
        <button type="button" class="md-btn" onClick={() => props.onCancel()}>{translate('btn_cancel')}</button>
        <button type="submit" class="md-btn primary" disabled={busy() || (!!setup() && code().length !== CODE_LENGTH)}>
          {translate(busy() ? 'signin_code_busy' : passkey() ? 'factor_passkey_create' : setup() ? 'factor_totp_enable' : 'signin_code_submit')}
        </button>
      </div>
    </form>
  )
}

/** The recovery codes, which can be seen this once. */
export function RecoveryCodes(props: { codes: string[]; onDone: () => void }) {
  const { translate } = useI18n()
  const [copied, setCopied] = createSignal(false)
  const text = () => props.codes.join('\n')

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text())
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch { window.prompt(translate('share_link_copy'), props.codes.join(' ')) }
  }
  const download = () => {
    const link = document.createElement('a')
    link.href = URL.createObjectURL(new Blob([`MeshDepot ${window.location.host}\n\n${text()}\n`], { type: 'text/plain' }))
    link.download = 'meshdepot-recovery-codes.txt'
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 1000)
  }

  return (
    <div class="md-factor">
      <p>{translate('factor_codes_hint')}</p>
      <ul class="md-recovery"><For each={props.codes}>{code => <li>{code}</li>}</For></ul>
      <div class="md-actions">
        <button type="button" class="md-btn" onClick={copy}>{translate(copied() ? 'share_link_copied' : 'share_link_copy')}</button>
        <button type="button" class="md-btn" onClick={download}>{translate('factor_codes_download')}</button>
      </div>
      <div class="md-dialog-actions"><button type="button" class="md-btn primary" onClick={() => props.onDone()}>{translate('factor_codes_done')}</button></div>
    </div>
  )
}
