import { Show, createEffect, createSignal, onCleanup } from 'solid-js'
import type { JSX } from 'solid-js'
import { Icon } from '../components/Icon'
import type { IconName } from '../components/Icon'

/**
 * A button with a panel below it. Escape and a click anywhere else close it, and
 * the focus goes back to the button. With `menu` the panel is a list of choices
 * that the arrow keys walk through.
 */
export function Dropdown(props: {
  label: JSX.Element
  icon?: IconName
  /** Marks the button: something chosen in here is in effect. */
  set?: boolean
  class?: string
  title?: string
  disabled?: boolean
  align?: 'left' | 'right'
  menu?: boolean
  children: (close: () => void) => JSX.Element
}) {
  const [open, setOpen] = createSignal(false)
  let root!: HTMLDivElement
  let button!: HTMLButtonElement
  let panel: HTMLDivElement | undefined
  const close = () => { setOpen(false); button.focus({ preventScroll: true }) }
  const items = () => [...(panel?.querySelectorAll<HTMLElement>('button, a[href], input, select') ?? [])]

  createEffect(() => {
    if (!open()) return
    const outside = (event: MouseEvent) => { if (!root.contains(event.target as Node)) setOpen(false) }
    document.addEventListener('mousedown', outside)
    onCleanup(() => document.removeEventListener('mousedown', outside))
    queueMicrotask(() => (items().find(item => item.getAttribute('aria-checked') === 'true') ?? items()[0])?.focus({ preventScroll: true }))
  })

  const onKeyDown = (event: KeyboardEvent) => {
    if (!open()) return
    if (event.key === 'Escape') { event.stopPropagation(); close() }
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
    if (!props.menu || !step) return
    event.preventDefault()
    const all = items()
    all[(all.indexOf(document.activeElement as HTMLElement) + step + all.length) % all.length]?.focus()
  }

  return (
    <div class="md-lib-drop" ref={root} onKeyDown={onKeyDown}>
      <button ref={button} class={`md-btn ${props.class ?? ''}`} classList={{ 'md-lib-set': props.set }} disabled={props.disabled}
        title={props.title} aria-haspopup={props.menu ? 'menu' : 'dialog'} aria-expanded={open()} onClick={() => setOpen(value => !value)}>
        <Show when={props.icon}>{name => <Icon name={name()} size={16} />}</Show>
        {props.label}
        <Icon name="chevronDown" size={14} class="md-lib-caret" />
      </button>
      <Show when={open()}>
        <div ref={panel} class="md-pop md-lib-pop" classList={{ right: props.align === 'right', menu: props.menu }} role={props.menu ? 'menu' : undefined}>
          {props.children(close)}
        </div>
      </Show>
    </div>
  )
}
