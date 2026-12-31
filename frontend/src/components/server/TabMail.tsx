import { Show, createSignal } from 'solid-js'
import { useI18n } from '../../i18n/index'
import { api } from '../../services/api'
import { Actions, Facts, Field, Fields, Loading, Notice, SaveButton, Section, ToggleRow } from '../../settings/ui'
import { formatDateTime } from '../../utils/datetime'
import { errorKey } from '../../utils/errorMessage'
import { resetDirty } from '../../utils/unsavedChanges'

/**
 * Outgoing mail server.
 *
 * The fields stay disabled while the service is switched off: they describe how
 * mail would be sent, and offering them for a service that sends none only
 * invites the question of why nothing arrives.
 */
export function TabMail(props: { showToast: (message: string, variant?: string) => void }) {
  const { translate, lang } = useI18n()
  const [loaded, setLoaded] = createSignal(false)
  const [loadError, setLoadError] = createSignal('')
  // The stored password never leaves the server; the response only says whether
  // there is one. The field stays EMPTY rather than being filled with asterisks
  // that read like something typed - the placeholder says what is going on, and
  // an empty field on save means "keep what is stored".
  const [form, setForm] = createSignal({ enabled: false, host: '', port: 587, username: '', password: '', from: '', from_name: '', encryption: 'starttls' })
  const [passwordStored, setPasswordStored] = createSignal(false)
  const [saving, setSaving] = createSignal(false)
  const [testing, setTesting] = createSignal(false)
  const [testResult, setTestResult] = createSignal('')
  const [testOk, setTestOk] = createSignal(false)
  /** Queue figures, so an administrator can see whether anything is stuck. */
  const [queue, setQueue] = createSignal({ queued: 0, sent: 0, last: '', minutes: 10 })
  const [error, setError] = createSignal('')
  const update = (change: Partial<ReturnType<typeof form>>) => setForm(current => ({ ...current, ...change }))

  api.adminGetMail().then((response: any) => {
    const data = response.data ?? {}
    update({
      enabled: !!data.enabled, host: data.host ?? '', port: data.port ?? 587, username: data.username ?? '',
      from: data.from ?? '', from_name: data.from_name ?? '', encryption: data.encryption ?? 'starttls',
    })
    setPasswordStored(!!data.password)
    setQueue({ queued: data.queued_count ?? 0, sent: data.sent_count ?? 0, last: data.last_sent_at ?? '', minutes: data.digest_minutes ?? 10 })
  }).catch((failure: unknown) => setLoadError(translate(errorKey(failure)))).finally(() => setLoaded(true))

  const save = async () => {
    setSaving(true); setError('')
    try {
      await api.adminSaveMail(form())
      if (form().password) { setPasswordStored(true); update({ password: '' }) }
      resetDirty()
      props.showToast(translate('toast_settings_saved'))
    } catch (failure: unknown) { setError(translate(errorKey(failure))) }
    finally { setSaving(false) }
  }

  /** Sends a test message with what is on screen, saved or not. */
  const test = async () => {
    setTesting(true); setError(''); setTestResult('')
    try {
      const response: any = await api.adminTestMail(form())
      const data = response.data ?? {}
      setTestOk(!!data.ok)
      setTestResult(data.ok
        ? translate('admin_mail_test_ok', { address: data.sent_to ?? '' })
        // The mail server's own words follow the translated sentence: "login
        // rejected" or "STARTTLS refused" is what an administrator can act on.
        : translate(data.error ?? 'error.mail_send_failed') + (data.detail ? ` (${data.detail})` : ''))
    } catch (failure: unknown) { setError(translate(errorKey(failure))) }
    finally { setTesting(false) }
  }

  return (
    <Show when={loaded()} fallback={<Loading />}>
      <Show when={!loadError()} fallback={<Notice>{loadError()}</Notice>}>
        <Section title={translate('set_mail_outgoing')} hint={translate('set_mail_hint')}>
          <ToggleRow label={translate('admin_mail_enable_label')} checked={form().enabled} onChange={enabled => update({ enabled })} />
          <fieldset class="md-settings-group" disabled={!form().enabled}>
            <Fields columns="minmax(0, 1fr) 100px 190px">
              <Field label={translate('admin_mail_host')} placeholder="smtp.example.org" value={form().host} onInput={event => update({ host: event.currentTarget.value })} />
              <Field label={translate('admin_mail_port')} type="number" min="1" max="65535" value={form().port} onInput={event => update({ port: parseInt(event.currentTarget.value) || 0 })} />
              <Field label={translate('admin_mail_encryption')} control={id =>
                <select id={id} class="md-input" value={form().encryption} onChange={event => update({ encryption: event.currentTarget.value })}>
                  <option value="starttls">STARTTLS (587)</option>
                  <option value="tls">TLS (465)</option>
                  <option value="none">{translate('admin_mail_encryption_none')}</option>
                </select>
              } />
            </Fields>
            <Fields>
              <Field label={translate('admin_mail_username')} autocomplete="off" value={form().username} onInput={event => update({ username: event.currentTarget.value })} />
              <Field label={translate('admin_mail_password')} type="password" autocomplete="new-password" placeholder={passwordStored() ? translate('set_mail_password_kept') : ''}
                value={form().password} onInput={event => update({ password: event.currentTarget.value })} />
            </Fields>
            <Fields>
              <Field label={translate('admin_mail_from')} placeholder="meshdepot@example.org" value={form().from} onInput={event => update({ from: event.currentTarget.value })} />
              <Field label={translate('admin_mail_from_name')} placeholder="MeshDepot" value={form().from_name} onInput={event => update({ from_name: event.currentTarget.value })} />
            </Fields>
            <p class="md-hint">{translate('admin_mail_auth_hint')}</p>
          </fieldset>
          <Actions>
            <SaveButton onClick={save} saving={saving()} label={translate('btn_save')} />
            <button class="md-btn" disabled={!form().enabled || testing()} onClick={test}>{translate(testing() ? 'admin_mail_testing' : 'admin_mail_test')}</button>
          </Actions>
          <div class="md-settings-result">
            <Notice>{error()}</Notice>
            <Notice kind={testOk() ? 'ok' : 'bad'}>{testResult()}</Notice>
          </div>
        </Section>
        {/* Counted per notification, not per message: a digest bundles several
            into one e-mail. */}
        <Section title={translate('set_mail_delivery')} hint={translate('set_mail_delivery_hint', { minutes: queue().minutes })}>
          <Facts items={[
            [translate('admin_mail_queued'), queue().queued],
            [translate('admin_mail_sent'), queue().sent],
            [translate('admin_mail_last_sent'), queue().last ? formatDateTime(queue().last, lang()) || queue().last : translate('set_never')],
          ]} />
        </Section>
      </Show>
    </Show>
  )
}
