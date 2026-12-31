import { Show, createEffect, createSignal, on } from 'solid-js'
import '../settings/controls.css'

interface UserAvatarProps {
  name: string
  avatarUrl?: string | null
  size?: number
  fontSize?: number
}

/** The user's picture, or their initials while there is none or it fails to load. */
export function UserAvatar(props: UserAvatarProps) {
  const size = () => `${props.size ?? 42}px`
  const initials = () => (props.name || '?').split(' ').map(word => word[0]).join('').toUpperCase().slice(0, 2)
  const [failed, setFailed] = createSignal(false)
  createEffect(on(() => props.avatarUrl, () => setFailed(false)))

  return (
    <Show when={props.avatarUrl && !failed()} fallback={
      <div class="md-avatar" style={{ width: size(), height: size(), 'font-size': `${props.fontSize ?? 16}px` }}>{initials()}</div>
    }>
      <img class="md-avatar" src={props.avatarUrl!} alt={props.name} style={{ width: size(), height: size() }} onError={() => setFailed(true)} />
    </Show>
  )
}
