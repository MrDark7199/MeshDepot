import { Index } from 'solid-js'
import { useI18n } from '../i18n/index'
import '../public/public.css'

export const CODE_LENGTH = 6

/**
 * The six digits from an authenticator app. One real field under six drawn
 * boxes: pasting, the keyboard's code suggestion and screen readers all work as
 * in any field.
 */
export function CodeField(props: { value: string; onInput: (code: string) => void; describedBy?: string; ref?: (element: HTMLInputElement) => void }) {
  const { translate } = useI18n()
  return (
    <div class="md-code">
      <input ref={element => props.ref?.(element)} type="text" inputmode="numeric" autocomplete="one-time-code"
        aria-label={translate('signin_code_label')} aria-describedby={props.describedBy} value={props.value}
        onInput={event => {
          props.onInput(event.currentTarget.value.replace(/\D/g, '').slice(0, CODE_LENGTH))
          event.currentTarget.value = props.value
        }} />
      <Index each={Array.from({ length: CODE_LENGTH })}>{(_, index) => (
        <span aria-hidden="true" classList={{ on: index === Math.min(props.value.length, CODE_LENGTH - 1) }}>{props.value[index] ?? ''}</span>
      )}</Index>
    </div>
  )
}
