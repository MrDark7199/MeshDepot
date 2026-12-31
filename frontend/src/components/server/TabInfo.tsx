import { For, Show, createSignal } from 'solid-js'
import { Icon } from '../Icon'
import { useI18n } from '../../i18n/index'
import { api } from '../../services/api'
import { Actions, Cell, Facts, Loading, Notice, Row, Section, Status, Table } from '../../settings/ui'

const SOURCE_CODE = 'https://github.com/MrDark7199/MeshDepot'

/** What is running here: version, license, and the health of every part. */
export function TabInfo() {
  const { translate } = useI18n()
  const [health, setHealth] = createSignal<any>(null)
  const [loading, setLoading] = createSignal(true)
  const load = () => { setLoading(true); api.adminHealth().then((response: any) => setHealth(response.data)).catch(() => setHealth(null)).finally(() => setLoading(false)) }
  load()

  // The server holds the version, so this page and the update notice agree.
  const [version, setVersion] = createSignal<any>(null)
  api.adminVersion().then((response: any) => setVersion(response.data)).catch(() => {})

  // 'off' is a subsystem switched off by a setting rather than a fault, but it
  // gets the danger colours all the same: it means nothing is being synced, and
  // in green with a footnote it read as "all good".
  const kind = (status: string) => status === 'ok' ? 'ok' : status === 'warn' ? 'warn' : 'bad'

  const versionText = () => {
    const info = version()
    if (!info?.current) return '-'
    if (info.newer) return <>{info.current}, <a href={info.url} target="_blank" rel="noreferrer">{translate('nav_update_available', { version: info.latest })}</a></>
    return info.latest ? translate('set_version_current', { version: info.current }) : info.current
  }

  return (
    <>
      <Section title={translate('admin_about_title')} hint={translate('set_about_hint')}>
        <Facts items={[
          [translate('label_version'), <>{versionText()}</>],
          [translate('field_license'), 'AGPL 3.0'],
          [translate('set_source_code'), <a href={SOURCE_CODE} target="_blank" rel="noreferrer">{SOURCE_CODE.replace('https://', '')}</a>],
        ]} />
      </Section>
      <Section wide title={translate('set_health')} hint={translate('set_health_hint')}>
        <Show when={!loading() || health()} fallback={<Loading />}>
          <Show when={health()} fallback={<Notice>{translate('admin_health_failed')}</Notice>}>
            <Table columns="minmax(0, 1fr) minmax(0, 1.7fr) 96px" head={[translate('set_col_part'), translate('set_col_details'), translate('set_col_status')]}>
              <For each={Object.entries(health().checks || health()) as [string, any][]}>{([key, check]) => (
                <Row>
                  <Cell><b class="md-wrap">{check.label_key ? translate(check.label_key, check.label_vars) : (check.label ?? key)}</b></Cell>
                  <Cell><span class="md-wrap">{check.message_key ? translate(check.message_key, check.vars) : check.message}</span><Show when={check.detail}><p class="md-wrap">{check.detail}</p></Show></Cell>
                  <Cell><Status kind={kind(check.status ?? 'ok')}>{translate('health_status_' + (check.status ?? 'ok'))}</Status></Cell>
                </Row>
              )}</For>
            </Table>
          </Show>
          <Actions><button class="md-btn" disabled={loading()} onClick={load}><Icon name="refresh" size={16} />{translate('set_refresh')}</button></Actions>
        </Show>
      </Section>
    </>
  )
}
