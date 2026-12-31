import { For, Show, createEffect, createSignal } from 'solid-js'
import { PlatformWizardModal } from './PlatformWizardModal'
import { PLATFORM_INFO, WIP_PLATFORMS } from './platformInfo'
import { PLATFORMS, PLATFORM_LABELS } from '../../constants/platforms'
import { api } from '../../services/api'
import { Cell, ConfirmDialog, Loading, Notice, Row, Section, Status, Table } from '../../settings/ui'
import type { User } from '../../types'
import { createCooldown } from '../../utils/cooldown'
import { errorKey } from '../../utils/errorMessage'

type Translate = (key: string, vars?: Record<string, string | number>) => string

/** What a platform is logged in with, in words. */
function loginNeeds(platform: string, translate: Translate): string {
  const info = PLATFORM_INFO[platform]
  if (info.requiresTotpSeed) return translate('set_login_totp')
  if (!info.supportsAutoLogin) return translate(platform === 'thingiverse' ? 'set_login_token' : 'set_login_key')
  return translate(info.hasToken ? 'set_login_password_key' : 'set_login_password')
}

/** One platform: its state, and sync, edit and remove. */
function PlatformStatusRow(props: {
  platform: string
  account: () => any | null
  onConfigure: () => void
  onRemove: () => void
  onSync: () => void
  syncing: () => boolean
  /** Server-wide library-sync switch; false hides the sync button. */
  syncEnabled: () => boolean
  translate: Translate
}) {
  const t = props.translate
  const info = PLATFORM_INFO[props.platform]
  const name = PLATFORM_LABELS[props.platform] ?? props.platform
  const wip = WIP_PLATFORMS.includes(props.platform)
  const configured = () => !!props.account()
  const cooldown = createCooldown()
  const blocked = () => cooldown.remaining() > 0
  // Seeded from the account, which the parent reloads after a triggered sync -
  // the server decides how long the button stays closed, not the click.
  createEffect(() => cooldown.start(props.account()?.sync_cooldown_seconds ?? 0))
  // Credentials that are stored but no longer decryptable (APP_KEY changed
  // after they were saved). They read as "not configured" everywhere, which
  // gives the user nothing to act on - so they get their own state.
  const credentialsUnreadable = () => !!props.account()?.credentials_unreadable
  const fullyConfigured = () => {
    const acc = props.account()
    if (!acc || credentialsUnreadable()) return false
    const hasUser = !!acc.username, hasPw = !!acc.has_password, hasTok = !!acc.token, hasTotp = !!acc.has_totp_secret
    if (info.requiresTotpSeed) return hasUser && hasPw && hasTotp
    if (!info.supportsAutoLogin) return hasTok && (!info.requiresUsername || hasUser)
    if (info.hasToken) return hasUser && hasPw && hasTok
    return hasUser && hasPw
  }
  // "Not set up" is no fault, an account with half its login missing is one.
  const state = () => {
    if (credentialsUnreadable()) return { kind: 'bad' as const, label: 'set_platform_unreadable', title: 'platform_unreadable_short' }
    if (fullyConfigured()) return { kind: 'ok' as const, label: 'set_platform_ready', title: 'platform_configured_short' }
    if (wip) return { kind: '' as const, label: 'set_platform_wip', title: 'platform_wip_hint' }
    if (configured()) return { kind: 'warn' as const, label: 'set_platform_incomplete', title: 'platform_not_configured_short' }
    return { kind: '' as const, label: 'set_platform_none', title: 'platform_not_configured_short' }
  }

  return (
    <Row>
      <Cell><b>{name}</b></Cell>
      <Cell label={t('set_col_status')}><Status kind={state().kind} title={t(state().title)}>{t(state().label)}</Status></Cell>
      <Cell label={t('set_col_login')}><span class="md-muted">{wip ? t('set_platform_wip_note') : loginNeeds(props.platform, t)}</span></Cell>
      <Cell actions>
        <Show when={configured() && props.syncEnabled()}>
          <button class="md-btn small" disabled={props.syncing() || blocked()} onClick={props.onSync}
            title={blocked() ? t('sync_cooldown_hint', { min: String(cooldown.minutes()) }) : ''}>
            {blocked() ? t('sync_cooldown_short', { min: String(cooldown.minutes()) }) : t('set_sync_now')}
          </button>
        </Show>
        <Show when={!wip}>
          <button class="md-btn small" aria-label={`${t(configured() ? 'btn_edit' : 'platform_setup_btn')}: ${name}`} onClick={props.onConfigure}>{t(configured() ? 'btn_edit' : 'platform_setup_btn')}</button>
        </Show>
        <Show when={configured()}>
          <button class="md-btn small quiet" aria-label={`${t('btn_remove')}: ${name}`} onClick={props.onRemove}>{t('btn_remove')}</button>
        </Show>
      </Cell>
    </Row>
  )
}

/**
 * Platform accounts tab - lists all supported platforms with their configured
 * credentials. Setting one up runs through {@link PlatformWizardModal}.
 */
export function TabPlatforms(props: { user: User; translate: any; showToast: (message: string, variant?: string) => void }) {
  const [accounts, setAccounts] = createSignal<any[]>([])
  const [syncHour, setSyncHour] = createSignal(3)
  // Server-wide switch. It outranks every per-account setting, so while it is
  // off no sync can be started here and the buttons that would try are hidden.
  const [syncEnabled, setSyncEnabled] = createSignal(true)
  const [loaded, setLoaded] = createSignal(false)
  const [loadError, setLoadError] = createSignal('')
  // Removing deletes the stored login, and only its owner can type it in again.
  const [pendingRemove, setPendingRemove] = createSignal<string | null>(null)
  const [wizardPlatform, setWizardPlatform] = createSignal<string | null>(null)
  const [syncingPlatform, setSyncingPlatform] = createSignal<string | null>(null)

  const load = () =>
    api.getPlatformAccounts(props.user.id)
      .then((r: any) => { setAccounts(r.data || []); setLoadError('') })
      .catch((failure: unknown) => setLoadError(props.translate(errorKey(failure))))
      .finally(() => setLoaded(true))

  api.getPublicSettings()
    .then((r: any) => {
      setSyncHour(r.data?.library_sync_hour ?? 3)
      setSyncEnabled((r.data?.library_sync_enabled ?? 1) === 1)
    })
    .catch(() => {})

  load()

  const accountForPlatform = (platform: string) =>
    accounts().find((a: any) => a.platform === platform) || null

  const removeAccount = async (platform: string) => {
    const acc = accountForPlatform(platform)
    if (!acc) return
    try {
      await api.deletePlatformAccount(props.user.id, acc.id)
      props.showToast(props.translate('toast_platform_removed'))
      load()
    } catch (failure: unknown) { props.showToast(props.translate(errorKey(failure)), 'error') }
  }

  const syncNow = async (platform: string) => {
    setSyncingPlatform(platform)
    try {
      await api.syncPlatformLibrary(props.user.id, platform)
      props.showToast(props.translate('platform_sync_started_toast'))
      // Picks up the cooldown the trigger just started, which closes the button.
      load()
    } catch (failure: unknown) {
      props.showToast(props.translate(errorKey(failure)), 'error')
    } finally { setSyncingPlatform(null) }
  }

  return (
    <>
      <Show when={!syncEnabled()}><Notice>{props.translate('platform_sync_server_disabled')}</Notice></Show>
      <Section wide title={props.translate('set_platforms_title')} hint={props.translate('set_platforms_hint')}>
        <Show when={loaded()} fallback={<Loading />}>
          <Show when={!loadError()} fallback={<Notice>{loadError()}</Notice>}>
            <Table columns="minmax(0, .9fr) minmax(0, 1fr) minmax(0, 1.4fr) 320px"
              head={[props.translate('label_platform'), props.translate('set_col_status'), props.translate('set_col_login'), '']}>
              <For each={PLATFORMS}>{platform => (
                <PlatformStatusRow
                  platform={platform}
                  account={() => accountForPlatform(platform)}
                  onConfigure={() => setWizardPlatform(platform)}
                  onRemove={() => setPendingRemove(platform)}
                  onSync={() => syncNow(platform)}
                  syncing={() => syncingPlatform() === platform}
                  syncEnabled={syncEnabled}
                  translate={props.translate}
                />
              )}</For>
            </Table>
          </Show>
        </Show>
      </Section>

      <Show when={pendingRemove()}>
        {platform => (
          <ConfirmDialog danger title={props.translate('set_platform_remove_title', { name: PLATFORM_LABELS[platform()] })}
            body={props.translate('set_platform_remove_body')} confirmLabel={props.translate('btn_remove')}
            onCancel={() => setPendingRemove(null)}
            onConfirm={() => { const doomed = platform(); setPendingRemove(null); removeAccount(doomed) }} />
        )}
      </Show>
      <Show when={wizardPlatform()}>
        <PlatformWizardModal
          platform={wizardPlatform()!}
          account={() => accountForPlatform(wizardPlatform()!)}
          userId={props.user.id}
          syncHour={syncHour}
          syncEnabled={syncEnabled}
          onClose={() => setWizardPlatform(null)}
          onSaved={load}
          showToast={props.showToast}
          translate={props.translate}
        />
      </Show>
    </>
  )
}
