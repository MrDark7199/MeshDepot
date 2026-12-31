import { Show } from 'solid-js'
import { Icon } from './Icon'

export type CardStatusKind = 'queued' | 'active' | 'updated' | 'no_change' | 'error'

/** What is happening to a design right now: a strip over its photo, or a line in a list. */
export function CardStatusBar(props: { kind: CardStatusKind; label: string; inline?: boolean }) {
  const icon = () => props.kind === 'error' ? 'alert' : props.kind === 'queued' ? 'clock' : 'check'
  return (
    <div class="md-lib-status" classList={{ inline: props.inline }} data-kind={props.kind}>
      <Show when={props.kind === 'active'} fallback={<Icon name={icon()} size={14} />}><i class="md-lib-spin" /></Show>
      <span class="md-ellipsis">{props.label}</span>
    </div>
  )
}
