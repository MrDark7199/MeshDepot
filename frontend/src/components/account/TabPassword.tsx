import { createSignal } from 'solid-js'
import { api } from '../../services/api'
import { Field, Notice, SaveButton, Section } from '../../settings/ui'
import type { User } from '../../types'
import { errorKey } from '../../utils/errorMessage'
import { resetDirty } from '../../utils/unsavedChanges'

/**
 * Password-change tab - three fields (current, new, confirm) with
 * visibility toggles and client-side validation before submission.
 */
export function TabPassword(props: { user: User; translate: any; showToast: (message: string, variant?: string) => void }) {
  const [cur, setCur] = createSignal('')
  const [nw, setNw] = createSignal('')
  const [rep, setRep] = createSignal('')
  const [saving, setSaving] = createSignal(false)
  const [err, setErr] = createSignal('')
  const [showCur, setShowCur] = createSignal(false)
  const [showNw, setShowNw] = createSignal(false)

  const save = async () => {
    if (!cur()) { setErr(props.translate('validation.current_password')); return }
    if (nw().length < 8) { setErr(props.translate('error.password_too_short')); return }
    if (nw() !== rep()) { setErr(props.translate('validation.password_mismatch')); return }
    if (nw() === cur()) { setErr(props.translate('validation.password_same')); return }
    setSaving(true); setErr('')
    try { await api.changePassword(props.user.id, { current_password: cur(), new_password: nw() }); props.showToast(props.translate('toast_password_changed')); resetDirty(); setCur(''); setNw(''); setRep('') }
    // The server answers with an i18n key ("error.wrong_password"); printing the
    // raw message put that key on screen.
    catch (e: unknown) { setErr(props.translate(errorKey(e))) }
    finally { setSaving(false) }
  }

  const onEnter = (event: KeyboardEvent) => { if (event.key === 'Enter') save() }

  return (
    <>
      <Section title={props.translate('set_change_password')} hint={props.translate('set_change_password_hint')}>
        <div class="md-settings-narrow">
          <Field label={props.translate('set_password_current')} autocomplete="current-password" secret={[showCur, setShowCur]}
            value={cur()} onInput={event => setCur(event.currentTarget.value)} onKeyDown={onEnter} />
          <Field label={props.translate('set_password_new')} autocomplete="new-password" secret={[showNw, setShowNw]} hint={props.translate('set_password_rule')}
            value={nw()} onInput={event => setNw(event.currentTarget.value)} onKeyDown={onEnter} />
          <Field label={props.translate('set_password_repeat')} autocomplete="new-password" secret={[showNw, setShowNw]}
            value={rep()} onInput={event => setRep(event.currentTarget.value)} onKeyDown={onEnter} />
        </div>
      </Section>
      <div class="md-settings-save">
        <Notice>{err()}</Notice>
        <SaveButton onClick={save} saving={saving()} label={props.translate('set_change_password')} />
      </div>
    </>
  )
}
