import { createSignal } from 'solid-js'
import { api } from '../services/api'
import { useI18n } from '../i18n/index'
import { Dialog, Field, Notice, SaveButton } from '../settings/ui'
import type { User } from '../types'
import { errorKey } from '../utils/errorMessage'

/**
 * Blocking modal that forces the user to set a new password before continuing.
 * Shown automatically when `user.must_change_password` is true.
 */
export function ForcePasswordChangeModal(props: { user: User; onChanged: () => void }) {
  const { translate } = useI18n()
  const [newPw, setNewPw] = createSignal('')
  const [confirm, setConfirm] = createSignal('')
  const [visible, setVisible] = createSignal(false)
  const [saving, setSaving] = createSignal(false)
  const [err, setErr] = createSignal('')

  const handle = async () => {
    if (!newPw() || newPw().length < 8) { setErr(translate('validation.password_short')); return }
    if (newPw() !== confirm()) { setErr(translate('validation.password_mismatch')); return }
    setSaving(true); setErr('')
    try { await api.forcePasswordChange(props.user.id, newPw()); props.onChanged() }
    catch (failure: unknown) { setErr(translate(errorKey(failure))) }
    finally { setSaving(false) }
  }

  return (
    <Dialog title={translate('force_pwd_title')}>
      <p class="md-settings-dialog-text">{translate('force_pwd_hint')}</p>
      <Notice>{err()}</Notice>
      <Field label={translate('set_password_new')} autocomplete="new-password" secret={[visible, setVisible]} hint={translate('set_password_rule')}
        value={newPw()} onInput={event => setNewPw(event.currentTarget.value)} />
      <Field label={translate('set_password_repeat')} autocomplete="new-password" secret={[visible, setVisible]}
        value={confirm()} onInput={event => setConfirm(event.currentTarget.value)} onKeyDown={event => { if (event.key === 'Enter') handle() }} />
      <div class="md-dialog-actions"><SaveButton onClick={handle} saving={saving()} label={translate('force_pwd_submit')} /></div>
    </Dialog>
  )
}
