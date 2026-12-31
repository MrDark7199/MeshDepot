import { Show, createSignal } from 'solid-js'
import { useI18n } from '../../i18n/index'
import { api } from '../../services/api'
import { Actions, Loading, Meter, Notice, SaveButton, Section, ToggleRow } from '../../settings/ui'
import { errorKey } from '../../utils/errorMessage'
import { resetDirty } from '../../utils/unsavedChanges'

/**
 * Automatic translation (Google Translate, free/no key), and a run that
 * translates all not-yet-translated designs in batches.
 */
export function TabTranslation(props: { showToast: (message: string, variant?: string) => void }) {
  const { translate } = useI18n()
  const [loaded, setLoaded] = createSignal(false)
  const [loadError, setLoadError] = createSignal('')
  const [enabled, setEnabled] = createSignal(true)
  const [saving, setSaving] = createSignal(false)
  const [error, setError] = createSignal('')
  const [running, setRunning] = createSignal(false)
  const [stopping, setStopping] = createSignal(false)
  const [runError, setRunError] = createSignal('')
  const [progress, setProgress] = createSignal<{ done: number; failed: number; remaining: number } | null>(null)

  api.adminGetSettings()
    .then((response: any) => setEnabled((response.data?.translation_enabled ?? 1) === 1))
    .catch((failure: unknown) => setLoadError(translate(errorKey(failure))))
    .finally(() => setLoaded(true))

  const save = async () => {
    setSaving(true); setError('')
    try {
      await api.adminSaveSettings({ translation_enabled: enabled() ? 1 : 0 })
      resetDirty()
      props.showToast(translate('toast_settings_saved'))
    } catch (failure: unknown) { setError(translate(errorKey(failure))) }
    finally { setSaving(false) }
  }

  /** Runs batches until everything is translated, no progress is made or it is cancelled. */
  const runBackfill = async () => {
    setRunning(true); setStopping(false); setRunError(''); setProgress(null)
    let done = 0
    let failed = 0
    try {
      while (!stopping()) {
        const response: any = await api.adminTranslationBackfill()
        const batch = response.data ?? {}
        if (!batch.configured) { setRunError(translate('admin_translation_disabled')); break }
        done += batch.processed ?? 0
        failed += batch.failed ?? 0
        setProgress({ done, failed, remaining: batch.remaining ?? 0 })
        if ((batch.remaining ?? 0) <= 0 || (batch.processed ?? 0) === 0) break
      }
    } catch (failure: unknown) { setRunError(translate(errorKey(failure))) }
    finally { setRunning(false) }
  }

  return (
    <Show when={loaded()} fallback={<Loading />}>
      <Section title={translate('admin_translation_heading')} hint={translate('set_translation_hint')}>
        <Show when={!loadError()} fallback={<Notice>{loadError()}</Notice>}>
          <Notice>{error()}</Notice>
          <ToggleRow label={translate('admin_translation_enable_label')} hint={translate('set_translation_provider')} checked={enabled()} onChange={setEnabled} />
          <Actions><SaveButton onClick={save} saving={saving()} label={translate('btn_save')} /></Actions>
        </Show>
      </Section>
      <Section title={translate('admin_translation_backfill_heading')} hint={translate('set_translation_backfill_hint')}>
        <Notice>{runError()}</Notice>
        <Show when={progress()}>
          {current => (
            <Meter plain label={translate('admin_translation_backfill_heading')} percent={current().done / Math.max(1, current().done + current().remaining) * 100}>
              {translate(running() ? 'set_translation_progress' : 'set_translation_done', { done: current().done, failed: current().failed, remaining: current().remaining })}
            </Meter>
          )}
        </Show>
        <Actions>
          <button class="md-btn" disabled={running()} onClick={runBackfill}>{translate(running() ? 'admin_translation_backfill_running' : 'set_translation_run')}</button>
          <Show when={running()}><button class="md-btn quiet" disabled={stopping()} onClick={() => setStopping(true)}>{translate('btn_cancel')}</button></Show>
        </Actions>
      </Section>
    </Show>
  )
}
