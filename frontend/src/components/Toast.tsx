import { Show } from 'solid-js'
import { Icon } from './Icon'
import '../queue/messages.css'

/**
 * Fixed-position toast notification displayed at the top centre of the screen.
 * Renders nothing when `message` is empty.
 */
export function Toast(props: {message:string; variant:string}) {
  const isError = () => props.variant === 'error'
  return (
    // The live region is always there: one that arrives together with its text
    // is not read out.
    <div class="md-toast-area" role={isError() ? 'alert' : 'status'}>
      <Show when={props.message}>
        <div class="md-toast" classList={{ bad: isError() }}>
          <Icon name={isError() ? 'alert' : 'check'} /><span>{props.message}</span>
        </div>
      </Show>
    </div>
  )
}
