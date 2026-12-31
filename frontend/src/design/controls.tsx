import { For, Show } from 'solid-js'
import { Icon } from '../components/Icon'
import { useI18n } from '../i18n/index'
import { useTheme } from '../ThemeContext'

/** Zero to five stars. Clicking the star that is set takes the rating away. */
export function Stars(props: { value: number; onChange?: (rating: number) => void }) {
  const { translate } = useI18n()
  const label = () => translate('dsgn_rated', { count: props.value })
  const star = (at: number) => <Icon name="star" size={18} fill={at <= props.value ? 'currentColor' : 'none'} class={at <= props.value ? 'on' : ''} />
  return (
    <Show when={props.onChange} fallback={
      <Show when={props.value}><span class="md-stars" role="img" aria-label={label()}><For each={[1, 2, 3, 4, 5]}>{star}</For></span></Show>
    }>
      <span class="md-stars" role="group" aria-label={label()}>
        <For each={[1, 2, 3, 4, 5]}>{at => (
          <button type="button" aria-label={translate('dsgn_rate', { count: at })} aria-pressed={at === props.value}
            onClick={() => props.onChange!(at === props.value ? 0 : at)}>{star(at)}</button>
        )}</For>
      </span>
    </Show>
  )
}

/** An on/off switch. Ink spells the state out instead of drawing a slider. */
export function Switch(props: { checked: boolean; onChange: (on: boolean) => void; label: string; disabled?: boolean }) {
  const { translate } = useI18n()
  const { layout } = useTheme()
  return (
    <button type="button" role="switch" class="md-switch" aria-checked={props.checked} aria-label={props.label} disabled={props.disabled}
      onClick={() => props.onChange(!props.checked)}>
      <Show when={layout() === 'ink'} fallback={<i />}>{translate(props.checked ? 'dsgn_on' : 'dsgn_off')}</Show>
    </button>
  )
}
