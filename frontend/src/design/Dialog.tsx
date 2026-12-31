import { onCleanup, onMount } from 'solid-js'
import type { JSX } from 'solid-js'
import { Icon } from '../components/Icon'
import { useI18n } from '../i18n/index'

/**
 * The frame of every dialog on the design page: title, close button, Escape, and
 * the focus inside while it is open and back where it was afterwards.
 */
export function Dialog(props: {
  title: string
  onClose: () => void
  /** Off where a stray click beside the dialog, or Escape, would throw something away. */
  closeOnBackdrop?: boolean
  width?: number
  children: JSX.Element
}) {
  const { translate } = useI18n()
  let box: HTMLDivElement | undefined
  const before = document.activeElement as HTMLElement | null

  const onKey = (event: KeyboardEvent) => {
    // A field with an open list of its own handles the key first.
    if (event.defaultPrevented) return
    if (event.key === 'Escape') { if (props.closeOnBackdrop !== false) props.onClose(); return }
    if (event.key !== 'Tab' || !box) return
    const stops = [...box.querySelectorAll<HTMLElement>('button:not(:disabled), a[href], input:not(:disabled), select, textarea')]
      .filter(element => element.getClientRects().length > 0)
    if (!stops.length) return
    const outside = !box.contains(document.activeElement)
    if (event.shiftKey && (outside || document.activeElement === stops[0])) { event.preventDefault(); stops[stops.length - 1].focus() }
    else if (!event.shiftKey && (outside || document.activeElement === stops[stops.length - 1])) { event.preventDefault(); stops[0].focus() }
  }
  onMount(() => {
    window.addEventListener('keydown', onKey)
    ;(box?.querySelector<HTMLElement>('[autofocus]') ?? box)?.focus()
  })
  onCleanup(() => { window.removeEventListener('keydown', onKey); before?.focus?.() })

  return (
    <div class="md-overlay" onClick={event => { if (event.target === event.currentTarget && props.closeOnBackdrop !== false) props.onClose() }}>
      <div ref={box} class="md-dialog md-design-dialog" role="dialog" aria-modal="true" aria-label={props.title} tabindex="-1"
        style={props.width ? { width: `min(${props.width}px, 100%)` } : undefined}>
        <div class="md-design-dialog-head">
          <h2 class="md-h2">{props.title}</h2>
          <button type="button" class="md-btn icon small quiet" aria-label={translate('btn_close')} onClick={() => props.onClose()}><Icon name="close" /></button>
        </div>
        {props.children}
      </div>
    </div>
  )
}
