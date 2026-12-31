import { createEffect, onCleanup, For, Show } from 'solid-js'
import { Icon } from './Icon'
import type { IconName } from './Icon'
import type { NotificationsStore } from '../hooks/useNotifications'
import { useI18n } from '../i18n/index'
import type { AppNotification } from '../types'
import { formatDate, formatDateTime, parseServerDate } from '../utils/datetime'
import '../queue/messages.css'

const DAY_MS = 86400000

/** The kind of event at a glance. Entries made in this tab carry no type. */
function iconFor(entry: AppNotification): IconName {
  const type = (entry as AppNotification & { type?: string }).type ?? ''
  if (entry.level === 'error') return 'alert'
  if (type === 'design_shared') return 'share'
  if (type === 'download_done') return 'download'
  if (type.includes('storage')) return 'server'
  return 'refresh'
}

/**
 * Bell button with unread badge and the dropdown panel listing the
 * notifications. All state lives in the passed-in store; this component only
 * renders it and closes the panel on an outside click or Escape.
 */
export function NotificationBell(props: {
  store: NotificationsStore
  translate: (key: string, vars?: Record<string, string | number>) => string
  /** Opens the notification settings; the link to them is left out without it. */
  onSettings?: () => void
}) {
  const { lang } = useI18n()
  let panelRef: HTMLDivElement | undefined
  let button!: HTMLButtonElement

  createEffect(() => {
    if (!props.store.panelOpen()) return
    const onPress = (mouseEvent: MouseEvent) => {
      if (panelRef && !panelRef.contains(mouseEvent.target as Node)) props.store.setPanelOpen(false)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      props.store.setPanelOpen(false)
      button.focus()
    }
    document.addEventListener('mousedown', onPress)
    document.addEventListener('keydown', onKey)
    onCleanup(() => { document.removeEventListener('mousedown', onPress); document.removeEventListener('keydown', onKey) })
  })

  /** Today the time, this week the weekday, before that the date. */
  const shortTime = (value: string) => {
    const date = parseServerDate(value)
    if (!date) return ''
    const now = new Date()
    const locale = lang() === 'de' ? 'de-DE' : 'en-GB'
    if (date.toDateString() === now.toDateString()) return date.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })
    if (now.getTime() - date.getTime() < 6 * DAY_MS) return date.toLocaleDateString(locale, { weekday: 'short' })
    return formatDate(value, lang())
  }

  const unread = () => props.store.unreadCount()

  return (
    <div ref={panelRef} class="md-bell">
      <button ref={button} type="button" class="md-bell-button" aria-expanded={props.store.panelOpen()}
        aria-label={unread() ? props.translate('pop_unread', { count: unread() }) : props.translate('notif_title')}
        onClick={() => props.store.setPanelOpen(isVisible => !isVisible)}>
        <Icon name="bell" size={20} />
        {/* One figure; it turns red as soon as an error is among the unread. */}
        <Show when={unread()}>
          <span class="md-bell-count" classList={{ bad: props.store.unreadError() > 0 }}>{unread() > 9 ? '9+' : unread()}</span>
        </Show>
      </button>
      <Show when={props.store.panelOpen()}>
        <section class="md-pop md-drop md-notes" aria-label={props.translate('notif_title')}>
          <header class="md-msg-head">
            <h2 class="md-h2">{props.translate('notif_title')}</h2>
            <Show when={props.store.notifications().length > 0}>
              <button type="button" class="md-btn quiet small" onClick={() => props.store.clearAll()}>{props.translate('pop_clear_all')}</button>
            </Show>
          </header>
          <Show when={props.store.notifications().length === 0}>
            <p class="md-notes-empty">{props.translate('notif_empty')}</p>
          </Show>
          <ul>
            <For each={props.store.notifications()}>{notification => (
              <li class="md-note" classList={{ unread: !notification.read_at, bad: notification.level === 'error' }}>
                <Icon name={iconFor(notification)} size={20} />
                <div>
                  <b>{notification.title}</b>
                  <Show when={notification.body}><p>{notification.body}</p></Show>
                </div>
                <time title={formatDateTime(notification.created_at, lang())}>{shortTime(notification.created_at)}</time>
                <button type="button" aria-label={props.translate('btn_remove')} title={props.translate('btn_remove')}
                  onClick={() => props.store.remove(notification)}><Icon name="close" size={16} /></button>
              </li>
            )}</For>
          </ul>
          <Show when={props.onSettings}>
            <footer>
              <button type="button" class="md-btn quiet small" onClick={() => { props.store.setPanelOpen(false); props.onSettings?.() }}>{props.translate('pop_settings')}</button>
            </footer>
          </Show>
        </section>
      </Show>
    </div>
  )
}
