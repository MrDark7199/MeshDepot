import { Show, createSignal } from 'solid-js'
import { platformLabel } from '../../constants/platforms'
import { useI18n } from '../../i18n/index'
import { api } from '../../services/api'
import { formatBytes } from '../../settings/format'
import { Bars, Figures, Loading, Meter, Notice, Section } from '../../settings/ui'
import type { User } from '../../types'
import { formatDate } from '../../utils/datetime'
import { errorKey } from '../../utils/errorMessage'

/**
 * Personal stats tab - the counts of designs, files, tags and collections, the
 * storage in use, and where the designs come from.
 */
export function TabStats(props: { user: User; translate: any }) {
  const { lang } = useI18n()
  const [stats, setStats] = createSignal<any>(null)
  const [error, setError] = createSignal('')

  api.getUserStats(props.user.id).then((response: any) => setStats(response.data)).catch((failure: unknown) => setError(props.translate(errorKey(failure))))

  const used = () => stats().used_bytes ?? 0
  const limit = () => stats().max_bytes ?? 0
  const percent = () => Math.min(100, used() / limit() * 100)
  const filesPerDesign = () => stats().design_count ? (stats().entry_count / stats().design_count).toFixed(1) : '-'
  const platforms = () => stats().platforms ?? []
  const platformTotal = () => platforms().reduce((total: number, platform: any) => total + platform.cnt, 0) || 1

  return (
    <Show when={stats()} fallback={<Show when={error()} fallback={<Loading />}><Notice>{error()}</Notice></Show>}>
      <Figures items={[
        { label: props.translate('stats_label_designs'), value: stats().design_count ?? 0, hint: props.translate('set_stat_with_source', { count: stats().synced_count ?? 0 }) },
        { label: props.translate('stats_label_files'), value: stats().entry_count ?? 0, hint: props.translate('stats_sub_all_versions') },
        { label: props.translate('set_stat_files_per_design'), value: filesPerDesign(), hint: props.translate('set_stat_average') },
        { label: props.translate('stats_label_tags'), value: stats().tag_count ?? 0, hint: props.translate('set_stat_collections', { count: stats().collection_count ?? 0 }) },
      ]} />
      {/* The limit only appears when there is one - "of ∞" would be noise for an
          account that has none. */}
      <Section title={props.translate('set_stat_storage')} hint={limit() > 0
        ? props.translate('set_stat_used_of', { used: formatBytes(used()), total: formatBytes(limit()) })
        : props.translate('set_stat_storage_hint')}>
        <Show when={limit() > 0} fallback={<p>{props.translate('set_stat_used_no_limit', { used: formatBytes(used()) })}</p>}>
          <Meter label={props.translate('set_stat_storage')} percent={percent()}>
            {props.translate('stats_pct_used_free', { pct: percent().toFixed(1), free: formatBytes(Math.max(0, limit() - used())) })}
          </Meter>
        </Show>
      </Section>
      <Show when={platforms().length > 0}>
        <Section title={props.translate('set_stat_platforms')} hint={props.translate('set_stat_platforms_hint')}>
          <Bars items={platforms().map((platform: any) => {
            const share = platform.cnt / platformTotal() * 100
            return { label: platformLabel(platform.source_platform, props.translate), percent: share, value: String(platform.cnt), hint: `${share.toFixed(0)} %` }
          })} />
        </Section>
      </Show>
      <Show when={stats().newest_design_at}>
        <Section title={props.translate('stats_label_latest_design')}>
          <p>{props.translate('set_stat_added', { date: formatDate(stats().newest_design_at, lang()) })}</p>
        </Section>
      </Show>
    </Show>
  )
}
