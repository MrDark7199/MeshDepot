import { For, Show, createSignal } from 'solid-js'
import { PLATFORMS, PLATFORM_LABELS } from '../../constants/platforms'
import { useI18n } from '../../i18n/index'
import { api } from '../../services/api'
import { DESIGN_UPDATE_MIN_DAYS } from '../../settings/format'
import { Cell, Field, Fields, Loading, Notice, Row, SaveButton, Section, Status, Table, ToggleRow } from '../../settings/ui'
import type { QueueBlock } from '../../types'
import { formatDateTime } from '../../utils/datetime'
import { errorKey } from '../../utils/errorMessage'
import { resetDirty } from '../../utils/unsavedChanges'

/**
 * Lower bound per platform, mirroring settingsSchema in the backend. Below 30 s
 * the platforms start rate-limiting; makerworld answers a burst with a captcha
 * that nothing here can solve, so it needs a much wider gap.
 */
const cooldownMin = (platform: string) => platform === 'makerworld' ? 200 : 30
const cooldownDefault = (platform: string) => platform === 'makerworld' ? 300 : 30

// Defaults for the auto-pause settings, mirroring the backend seeds.
const BLOCK_THRESHOLD_DEFAULT = 3
const BLOCK_HOURS_DEFAULT = 24

/** What the server does with the platforms on its own: sync, updates, downloads. */
export function TabSync(props: { showToast: (message: string, variant?: string) => void }) {
  const { translate, lang } = useI18n()
  const [loaded, setLoaded] = createSignal(false)
  const [loadError, setLoadError] = createSignal('')
  const [saving, setSaving] = createSignal(false)
  const [error, setError] = createSignal('')

  const [syncEnabled, setSyncEnabled] = createSignal(true)
  const [syncHour, setSyncHour] = createSignal(3)
  // Design updates: re-download of designs already in the library. Separate from
  // the library sync because they hit the platforms independently of it.
  const [updateEnabled, setUpdateEnabled] = createSignal(true)
  const [updateDays, setUpdateDays] = createSignal(DESIGN_UPDATE_MIN_DAYS)
  const [cooldowns, setCooldowns] = createSignal<Record<string, number>>({})
  // As stored. Only what was changed is checked and sent, so that one old value
  // below today's minimum does not block saving everything else.
  const [storedCooldowns, setStoredCooldowns] = createSignal<Record<string, number>>({})
  const changedCooldowns = () => PLATFORMS.filter(platform => cooldowns()[platform] !== storedCooldowns()[platform])
  // Auto-pause: after N anti-bot/rate-limit hits in a row a platform's queue is
  // paused for a number of hours and resumes on its own. queueBlocks holds the
  // current per-platform state so the admin can see and lift an active pause.
  const [blockThreshold, setBlockThreshold] = createSignal(BLOCK_THRESHOLD_DEFAULT)
  const [blockHours, setBlockHours] = createSignal(BLOCK_HOURS_DEFAULT)
  const [queueBlocks, setQueueBlocks] = createSignal<QueueBlock[]>([])
  const [switching, setSwitching] = createSignal('')

  const readSettings = async () => ((await api.adminGetSettings()) as { data?: any }).data ?? {}
  const readBlocks = (settings: any) => setQueueBlocks(Array.isArray(settings.queue_blocks) ? settings.queue_blocks : [])

  // Without the stored values there is no form: it would show the defaults, and
  // saving would write them over whatever is set.
  readSettings().then(settings => {
    setSyncHour(settings.library_sync_hour ?? 3)
    setSyncEnabled((settings.library_sync_enabled ?? 1) === 1)
    setUpdateEnabled((settings.design_update_enabled ?? 1) === 1)
    setUpdateDays(settings.design_update_min_days ?? DESIGN_UPDATE_MIN_DAYS)
    setCooldowns(Object.fromEntries(PLATFORMS.map(platform => [platform, settings[`download_cooldown_${platform}`] ?? cooldownDefault(platform)])))
    setStoredCooldowns(cooldowns())
    setBlockThreshold(settings.queue_block_threshold ?? BLOCK_THRESHOLD_DEFAULT)
    setBlockHours(settings.queue_block_hours ?? BLOCK_HOURS_DEFAULT)
    readBlocks(settings)
  }).catch((failure: unknown) => setLoadError(translate(errorKey(failure)))).finally(() => setLoaded(true))

  // The same limits are enforced in the backend; checking here as well names the
  // offending platform instead of leaving the admin to guess which field the
  // server complained about.
  const violation = (): string => {
    if (updateEnabled() && updateDays() < DESIGN_UPDATE_MIN_DAYS) return translate('error.design_update_interval_too_low')
    const platform = changedCooldowns().find(name => cooldowns()[name] < cooldownMin(name))
    if (!platform) return ''
    return platform === 'makerworld' ? translate('error.cooldown_makerworld_too_low') : `${PLATFORM_LABELS[platform]}: ${translate('error.cooldown_too_low')}`
  }

  const save = async () => {
    const problem = violation()
    setError(problem)
    if (problem) return
    setSaving(true)
    try {
      await api.adminSaveSettings({
        library_sync_hour: syncHour(), library_sync_enabled: syncEnabled() ? 1 : 0,
        design_update_enabled: updateEnabled() ? 1 : 0, ...(updateEnabled() ? { design_update_min_days: updateDays() } : {}),
        ...Object.fromEntries(changedCooldowns().map(platform => [`download_cooldown_${platform}`, cooldowns()[platform]])),
        queue_block_threshold: blockThreshold(), queue_block_hours: blockHours(),
      })
      setStoredCooldowns(cooldowns())
      resetDirty()
      props.showToast(translate('toast_settings_saved'))
    } catch (failure: unknown) { setError(translate(errorKey(failure))) }
    finally { setSaving(false) }
  }

  const blockOf = (platform: string) => queueBlocks().find(block => block.platform === platform)
  const suspended = (platform: string) => !!blockOf(platform)?.paused || !!blockOf(platform)?.blocked
  /** Pauses or resumes a queue at once. Reads back only the queues, not the form. */
  const switchQueue = async (platform: string) => {
    setSwitching(platform)
    try {
      if (suspended(platform)) await api.adminResumeQueue(platform)
      else await api.adminPauseQueue(platform)
      readBlocks(await readSettings())
    } catch (failure: unknown) { props.showToast(translate(errorKey(failure)), 'error') }
    finally { setSwitching('') }
  }
  const queueState = (platform: string) => {
    const block = blockOf(platform)
    if (block?.blocked) return translate('set_queue_until', { until: block.until ? formatDateTime(block.until, lang()) : '' })
    return translate(block?.paused ? 'set_queue_paused' : 'admin_queue_active')
  }

  return (
    <Show when={loaded()} fallback={<Loading />}>
      <Show when={!loadError()} fallback={<Notice>{loadError()}</Notice>}>
        {/* No "run now" here. This page configures the scheduled sync for the
            whole server; the manual run belongs to the account that owns the
            platform credentials and lives in its sync settings. */}
        <Section title={translate('set_sync_library')} hint={translate('set_server_library_hint')}>
          <ToggleRow label={translate('admin_library_sync_enabled_label')} hint={translate('set_server_overrides')} checked={syncEnabled()} onChange={setSyncEnabled} />
          {/* No point in picking an hour for a sync that never runs. */}
          <Show when={syncEnabled()}>
            <Field short label={translate('admin_library_sync_time_label')} control={id =>
              <select id={id} class="md-input" value={syncHour()} onChange={event => setSyncHour(parseInt(event.currentTarget.value))}>
                <For each={Array.from({ length: 24 }, (_, hour) => hour)}>{hour => <option value={hour}>{String(hour).padStart(2, '0')}:00</option>}</For>
              </select>
            } />
          </Show>
        </Section>

        <Section title={translate('admin_design_update_heading')} hint={translate('set_sync_updates_hint')}>
          <ToggleRow label={translate('admin_design_update_enabled_label')} hint={translate('set_server_overrides')} checked={updateEnabled()} onChange={setUpdateEnabled} />
          {/* An interval for updates that never run would only be misleading. */}
          <Show when={updateEnabled()}>
            <Field short label={translate('admin_design_update_days_label')} unit={translate('unit_days')} type="number" min={DESIGN_UPDATE_MIN_DAYS}
              hint={translate('set_server_days_hint', { min: DESIGN_UPDATE_MIN_DAYS })} invalid={updateDays() < DESIGN_UPDATE_MIN_DAYS}
              value={updateDays()} onInput={event => setUpdateDays(parseInt(event.currentTarget.value) || 0)} />
          </Show>
        </Section>

        <Section wide title={translate('set_queues')} hint={translate('set_queues_hint')}>
          <Table columns="minmax(0, 1fr) minmax(0, 1.6fr) 190px 116px" head={[translate('label_platform'), translate('set_col_status'), translate('set_col_pause'), '']}>
            <For each={PLATFORMS}>{platform => (
              <Row>
                <Cell><b>{PLATFORM_LABELS[platform]}</b></Cell>
                <Cell label={translate('set_col_status')}>
                  <Status kind={suspended(platform) ? 'warn' : 'ok'} title={blockOf(platform)?.reason}>{queueState(platform)}</Status>
                </Cell>
                <Cell label={translate('set_col_pause')}>
                  <span class="md-settings-seconds">
                    <span class="md-field-box unit">
                      <input class="md-input" type="number" min={cooldownMin(platform)} max="3600" aria-label={`${translate('set_col_pause')}: ${PLATFORM_LABELS[platform]}`}
                        aria-invalid={cooldowns()[platform] < cooldownMin(platform) || undefined} value={cooldowns()[platform]}
                        onInput={event => { const seconds = Math.max(0, parseInt(event.currentTarget.value) || 0); setCooldowns(current => ({ ...current, [platform]: seconds })) }} />
                      <span>{translate('unit_seconds')}</span>
                    </span>
                    <small>{translate('admin_cooldown_min', { min: cooldownMin(platform) })}</small>
                  </span>
                </Cell>
                <Cell actions>
                  <button class="md-btn small" disabled={switching() === platform} onClick={() => switchQueue(platform)}
                    aria-label={`${translate(suspended(platform) ? 'admin_queue_resume' : 'admin_queue_pause')}: ${PLATFORM_LABELS[platform]}`}>
                    {translate(suspended(platform) ? 'admin_queue_resume' : 'admin_queue_pause')}
                  </button>
                </Cell>
              </Row>
            )}</For>
          </Table>
        </Section>

        <Section title={translate('set_auto_pause')} hint={translate('set_auto_pause_hint')}>
          <Fields>
            <Field label={translate('set_block_threshold')} type="number" min="1" max="20" value={blockThreshold()}
              onInput={event => setBlockThreshold(Math.max(1, parseInt(event.currentTarget.value) || 1))} />
            <Field label={translate('set_block_hours')} unit={translate('set_unit_hours')} type="number" min="1" max="720" value={blockHours()}
              onInput={event => setBlockHours(Math.max(1, parseInt(event.currentTarget.value) || 1))} />
          </Fields>
        </Section>

        <div class="md-settings-save">
          <Notice>{error()}</Notice>
          <SaveButton onClick={save} saving={saving()} label={translate('btn_save')} />
        </div>
      </Show>
    </Show>
  )
}
