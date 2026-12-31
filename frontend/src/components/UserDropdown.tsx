import { Show, onCleanup, onMount } from 'solid-js'
import { Icon } from './Icon'
import { UserAvatar } from './UserAvatar'
import { useI18n } from '../i18n/index'
import '../queue/messages.css'

export function UserDropdown(props: {
  user: any
  onLogout: () => void
  onAccountSettings: () => void
  onServerSettings: () => void
  /** Straight to the themes; the entry is left out without it. */
  onAppearance?: () => void
}) {
  const { translate } = useI18n()
  let menu!: HTMLDivElement

  // Whether the menu is open is up to the button that opened it, so Escape goes
  // through that button rather than past it.
  onMount(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      const button = menu.parentElement?.querySelector<HTMLButtonElement>('.md-account-button')
      button?.click()
      button?.focus()
    }
    document.addEventListener('keydown', onKey)
    onCleanup(() => document.removeEventListener('keydown', onKey))
  })

  return (
    <div ref={menu} class="md-pop md-drop md-usermenu">
      <div class="md-usermenu-who">
        <UserAvatar name={props.user.name || props.user.email || '?'} avatarUrl={props.user.avatar_url} size={36} fontSize={14} />
        <div>
          <b class="md-ellipsis">{props.user.name || props.user.email}</b>
          <Show when={props.user.name && props.user.email}><p class="md-ellipsis">{props.user.email}</p></Show>
          <Show when={props.user.admin}><p>{translate('pop_admin')}</p></Show>
        </div>
      </div>
      <button type="button" onClick={() => props.onAccountSettings()}><Icon name="user" />{translate('pop_account')}</button>
      <Show when={props.onAppearance}>
        <button type="button" onClick={() => props.onAppearance?.()}><Icon name="image" />{translate('pop_look')}</button>
      </Show>
      <Show when={props.user.admin}>
        <button type="button" onClick={() => props.onServerSettings()}><Icon name="server" />{translate('pop_server')}</button>
      </Show>
      <hr />
      <button type="button" onClick={() => props.onLogout()}><Icon name="logout" />{translate('btn_sign_out')}</button>
    </div>
  )
}
