import { useI18n } from '../i18n/index'
import '../settings/controls.css'

/**
 * The on/off switch used across the application.
 *
 * Lives on its own because several places want it, and a switch that looks
 * slightly different in each is the kind of drift that starts with a copy.
 * `label` names it for screen readers where no visible text does.
 */
export function ToggleSwitch(props: { checked: boolean; onChange: (newValue: boolean) => void; disabled?: boolean; label?: string }) {
  const { translate } = useI18n()
  return (
    <button type="button" class="md-toggle" role="switch" aria-checked={props.checked} aria-label={props.label} disabled={props.disabled}
      onClick={() => props.onChange(!props.checked)}>
      {/* Ink writes the state out instead of moving a knob. */}
      <span aria-hidden="true">{translate(props.checked ? 'set_on' : 'set_off')}</span>
    </button>
  )
}
