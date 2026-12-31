import { For, Show, createSignal, onCleanup, onMount } from 'solid-js'
import type { StlViewerModalProps } from '../components/StlViewer'
import { Icon } from '../components/Icon'

/**
 * The files of the version, in one row of the title bar. More than fit are reached
 * with the wheel, by swiping, or with the two arrows, which only show up then.
 */
export function ViewerFiles(props: { files: NonNullable<StlViewerModalProps['files']>; translate: (key: any, params?: any) => string }) {
  const [overflowing, setOverflowing] = createSignal(false)
  const [atStart, setAtStart] = createSignal(true)
  const [atEnd, setAtEnd] = createSignal(true)
  let frame!: HTMLDivElement
  let row!: HTMLElement

  const measure = () => {
    // Against the whole width, not the row's own: the arrows take their room from
    // the row, and measuring that would keep them once they are there.
    setOverflowing(row.scrollWidth > frame.clientWidth + 1)
    setAtStart(row.scrollLeft <= 1)
    setAtEnd(row.scrollLeft + row.clientWidth >= row.scrollWidth - 1)
  }
  const showActive = () => {
    const active = row.querySelector<HTMLElement>('[aria-current]')
    if (active) row.scrollLeft += active.getBoundingClientRect().left + active.offsetWidth / 2 - row.getBoundingClientRect().left - row.clientWidth / 2
    measure()
  }
  const page = (direction: 1 | -1) => row.scrollBy({
    left: direction * row.clientWidth * 0.8,
    behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
  })
  // A mouse has a wheel for up and down only; sideways input is left to the browser.
  const onWheel = (event: WheelEvent) => {
    if (!overflowing() || event.ctrlKey || event.shiftKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return
    event.preventDefault()
    row.scrollLeft += event.deltaY * (event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 24 : 1)
  }

  onMount(() => {
    const observer = new ResizeObserver(measure)
    observer.observe(frame)
    observer.observe(row)
    row.addEventListener('wheel', onWheel, { passive: false })
    const first = requestAnimationFrame(() => { measure(); showActive() })
    onCleanup(() => { observer.disconnect(); cancelAnimationFrame(first); row.removeEventListener('wheel', onWheel) })
  })

  const arrow = (direction: 1 | -1) => (
    <Show when={overflowing()}>
      <button class="md-btn icon small quiet md-viewer-files-step" disabled={direction < 0 ? atStart() : atEnd()} onClick={() => page(direction)}
        aria-label={props.translate(direction < 0 ? 'dsgn_files_back' : 'dsgn_files_on')} title={props.translate(direction < 0 ? 'dsgn_files_back' : 'dsgn_files_on')}>
        <Icon name={direction < 0 ? 'chevronLeft' : 'chevronRight'} size={16} />
      </button>
    </Show>
  )

  return (
    <div ref={frame} class="md-viewer-strip">
      {arrow(-1)}
      <nav ref={row} class="md-viewer-files" aria-label={props.translate('tab_files')} onScroll={measure}>
        <For each={props.files}>{file => (
          <button class={file.active ? 'on' : ''} aria-current={file.active ? 'true' : undefined} title={file.name}
            onClick={() => { if (!file.active) file.open() }}>
            {file.name}
          </button>
        )}</For>
      </nav>
      {arrow(1)}
    </div>
  )
}
