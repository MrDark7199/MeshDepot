import { For, Show, createSignal, onCleanup } from 'solid-js'
import type { JSX } from 'solid-js'
import { Portal } from 'solid-js/web'
import { Icon } from '../components/Icon'
import type { IconName } from '../components/Icon'
import './menu.css'

export interface MenuItem {
  label: string
  icon?: IconName
  onSelect: () => void
  danger?: boolean
  disabled?: boolean
  /** A second line under the label, for example why it cannot be used. */
  hint?: string
  /** Given, the entry is one of several to choose from and carries a mark. */
  checked?: boolean
  /** Leaves the menu open, for a choice that is followed by another one. */
  stay?: boolean
}
export interface MenuGroup { title?: string; items: MenuItem[] }

/**
 * A button that opens a list of actions. The list is drawn at the end of the app
 * rather than next to its button: the panels it is used in scroll, and glass
 * panels are a containing block of their own, so either would cut it off.
 */
export function Menu(props: {
  label: string
  groups: () => MenuGroup[]
  /** Classes of the button. */
  class?: string
  children: JSX.Element
  disabled?: boolean
}) {
  const [place, setPlace] = createSignal<JSX.CSSProperties | null>(null)
  let button: HTMLButtonElement | undefined
  let list: HTMLDivElement | undefined

  const groups = () => props.groups().filter(group => group.items.length > 0)

  const close = (refocus = false) => {
    if (!place()) return
    setPlace(null)
    window.removeEventListener('keydown', onKey, true)
    window.removeEventListener('pointerdown', onOutside, true)
    window.removeEventListener('resize', onMove)
    window.removeEventListener('scroll', onMove, true)
    if (refocus) button?.focus()
  }
  // Also hears the window being resized, where the target is no element.
  const onMove = (event: Event) => { if (!(event.target instanceof Node && list?.contains(event.target))) close() }
  const onOutside = (event: Event) => {
    const target = event.target as Node
    if (!list?.contains(target) && !button?.contains(target)) close()
  }
  // Heard before anything else on the page: Escape closes the menu alone, not
  // the dialog or the viewer it was opened in.
  const onKey = (event: KeyboardEvent) => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); close(true); return }
    if (event.key === 'Tab') { close(); return }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    event.preventDefault()
    const entries = [...(list?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])]
    const at = entries.indexOf(document.activeElement as HTMLButtonElement)
    entries[(at + (event.key === 'ArrowDown' ? 1 : -1) + entries.length) % entries.length]?.focus()
  }

  const open = () => {
    const box = button!.getBoundingClientRect()
    const below = window.innerHeight - box.bottom
    const upwards = below < 280 && box.top > below
    setPlace({
      ...(upwards ? { bottom: `${window.innerHeight - box.top + 6}px` } : { top: `${box.bottom + 6}px` }),
      // Aligned to the side of the button that leaves more room.
      ...(box.left + box.width / 2 > document.documentElement.clientWidth / 2
        ? { right: `${Math.max(8, document.documentElement.clientWidth - box.right)}px` }
        : { left: `${Math.max(8, box.left)}px` }),
      'max-height': `${Math.max(180, (upwards ? box.top : below) - 20)}px`,
    })
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('pointerdown', onOutside, true)
    window.addEventListener('resize', onMove)
    window.addEventListener('scroll', onMove, true)
    queueMicrotask(() => list?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true }))
  }
  onCleanup(() => close())

  return (
    <>
      <button ref={button} type="button" class={props.class ?? 'md-btn icon small quiet'} aria-label={props.label} title={props.label}
        aria-haspopup="menu" aria-expanded={!!place()} disabled={props.disabled}
        onClick={event => { event.stopPropagation(); if (place()) close(); else open() }}>
        {props.children}
      </button>
      <Show when={place()}>
        <Portal mount={document.getElementById('root')!}>
          <div ref={list} class="md-pop md-menu" role="menu" aria-label={props.label} style={place()!} onClick={event => event.stopPropagation()}>
            <For each={groups()}>{group => (
              <div class="md-menu-group" role="group" aria-label={group.title}>
                <Show when={group.title}><div class="md-menu-title">{group.title}</div></Show>
                <For each={group.items}>{item => (
                  <button type="button" role={item.checked === undefined ? 'menuitem' : 'menuitemradio'} aria-checked={item.checked}
                    class="md-menu-item" classList={{ danger: item.danger }} disabled={item.disabled}
                    onClick={() => { if (!item.stay) close(true); item.onSelect() }}>
                    <Show when={item.checked === undefined} fallback={<span class="md-menu-mark"><Show when={item.checked}><Icon name="check" size={16} /></Show></span>}>
                      <Show when={item.icon}><Icon name={item.icon!} size={16} /></Show>
                    </Show>
                    <span class="md-menu-text">{item.label}<Show when={item.hint}><small>{item.hint}</small></Show></span>
                  </button>
                )}</For>
              </div>
            )}</For>
          </div>
        </Portal>
      </Show>
    </>
  )
}
