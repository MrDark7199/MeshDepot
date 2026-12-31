import { Show, createSignal } from 'solid-js'
import { platformLabel } from '../../constants/platforms'
import { useI18n } from '../../i18n/index'
import { api } from '../../services/api'
import { formatBytes } from '../../settings/format'
import { Bars, Figures, Loading, Meter, Notice, Section } from '../../settings/ui'
import { formatDateTime } from '../../utils/datetime'
import { errorKey } from '../../utils/errorMessage'

/** Server statistics: counts, disk space, storage per user, designs by platform. */
export function TabStats() {
  const { translate, lang } = useI18n()
  const [data, setData] = createSignal<any>(null)
  const [error, setError] = createSignal('')

  api.adminStats()
    .then((response: any) => response.data ? setData(response.data) : setError(translate('admin_no_data')))
    .catch((failure: unknown) => setError(translate(errorKey(failure))))

  const diskUsed = () => (data().disk_total ?? 0) - (data().disk_free ?? 0)
  const diskPercent = () => diskUsed() / data().disk_total * 100
  const users = () => data().per_user ?? []
  const platforms = () => data().platforms ?? []
  const mostUsed = () => Math.max(1, ...users().map((user: any) => parseInt(user.used_bytes || '0')))

  const userBar = (user: any) => {
    const bytes = parseInt(user.used_bytes || '0')
    const limit = parseInt(user.storage_quota_bytes || '0')
    return {
      label: user.name,
      // Without a limit the bar compares members with each other. With one it
      // shows how full that member is, which is the more useful reading and the
      // one a limit invites.
      percent: bytes / (limit > 0 ? limit : mostUsed()) * 100,
      tight: limit > 0 && bytes >= limit * 0.8,
      value: limit > 0 ? translate('set_amount_of', { used: formatBytes(bytes), total: formatBytes(limit) }) : formatBytes(bytes),
      hint: translate('admin_user_designs', { count: user.design_count ?? 0 }),
    }
  }

  return (
    <Show when={data()} fallback={<Show when={error()} fallback={<Loading />}><Notice>{error()}</Notice></Show>}>
      <Figures items={[
        { label: translate('admin_stat_users'), value: data().user_count ?? 0, hint: translate('admin_stat_active', { count: data().active_users ?? 0 }) },
        { label: translate('admin_stat_designs'), value: data().design_count ?? 0, hint: translate('admin_stat_synced', { count: data().synced_count ?? 0 }) },
        { label: translate('admin_stat_files'), value: data().file_count ?? 0, hint: translate('set_stat_tags_collections', { tags: data().tag_count ?? 0, collections: data().collection_count ?? 0 }) },
        { label: translate('admin_stat_storage'), value: formatBytes(data().total_bytes ?? 0), hint: translate('set_stat_by_designs') },
        // Counted per notification, not per message - pending ones are bundled
        // into one e-mail.
        { label: translate('admin_stat_notifications'), value: data().notification_count ?? 0, hint: translate('set_stat_mail', { queued: data().mail_queued ?? 0, sent: data().mail_sent ?? 0 }) },
      ]} />
      <Show when={(data().disk_total ?? 0) > 0}>
        <Section title={translate('set_disk')} hint={translate('set_disk_total', { total: formatBytes(data().disk_total) })}>
          <Meter label={translate('set_disk')} percent={diskPercent()}>
            {translate('set_disk_used', { used: formatBytes(diskUsed()), pct: Math.round(diskPercent()), free: formatBytes(data().disk_free ?? 0) })}
          </Meter>
        </Section>
      </Show>
      <Show when={users().length > 0}>
        <Section title={translate('set_storage_per_user')}><Bars items={users().map(userBar)} /></Section>
      </Show>
      <Show when={platforms().length > 0}>
        <Section title={translate('set_designs_by_platform')}>
          <Bars items={platforms().map((platform: any) => ({
            label: platformLabel(platform.platform, translate), value: String(platform.cnt), percent: platform.cnt / (data().design_count || 1) * 100,
          }))} />
        </Section>
      </Show>
      <Show when={data().newest_design_at}>
        <Section title={translate('stats_label_latest_design')}><p>{translate('set_stat_added', { date: formatDateTime(data().newest_design_at, lang()) })}</p></Section>
      </Show>
    </Show>
  )
}
