import { Show, createSignal } from 'solid-js'
import { api } from '../services/api'
import { Icon } from './Icon'
import '../queue/messages.css'

interface VersionInfo {
  current: string
  latest: string
  newer: boolean
  url: string
}

const CLOSED_KEY = 'meshdepot_update_notice_closed'

const readClosedVersion = (): string => {
  try { return sessionStorage.getItem(CLOSED_KEY) ?? '' } catch { return '' }
}

/**
 * Tells an admin that a newer MeshDepot has been released on GitHub. Quiet on
 * purpose: a line in the corner, not a banner over the library. Closing it
 * lasts for the browser session and for that version only, so a later release
 * shows up again.
 */
export function UpdateNotice(props: { translate: (key: any, params?: any) => string }) {
  const [info, setInfo] = createSignal<VersionInfo | null>(null)
  const [closedVersion, setClosedVersion] = createSignal(readClosedVersion())
  api.adminVersion().then((response: any) => setInfo(response.data)).catch(() => {})

  const visible = () => {
    const current = info()
    return !!current && current.newer && current.latest !== closedVersion()
  }
  const close = () => {
    const latest = info()?.latest ?? ''
    setClosedVersion(latest)
    try { sessionStorage.setItem(CLOSED_KEY, latest) } catch { /* hidden for this page only */ }
  }

  return (
    <Show when={visible()}>
      <div class="md-pop md-update" role="status">
        <Icon name="refresh" />
        <Show when={info()!.url} fallback={<span>{props.translate('nav_update_available', { version: info()!.latest })}</span>}>
          <a href={info()!.url} target="_blank" rel="noopener noreferrer">
            {props.translate('nav_update_available', { version: info()!.latest })}
          </a>
        </Show>
        <button type="button" class="md-btn quiet icon small" onClick={close} aria-label={props.translate('btn_close')}><Icon name="close" size={16} /></button>
      </div>
    </Show>
  )
}
