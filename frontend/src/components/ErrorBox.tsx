import { Show } from 'solid-js'
import '../settings/controls.css'

/** Inline error box. */
export function ErrorBox(props: { message: string }) {
  return <Show when={props.message}><div class="md-notice bad" role="alert">{props.message}</div></Show>
}
