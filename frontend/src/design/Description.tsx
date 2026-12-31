import { Show, createEffect, createSignal, onCleanup } from 'solid-js'
import { useI18n } from '../i18n/index'
import { descriptionCss } from '../utils/description'

/**
 * A design's description. Platforms hand over anything from one line to an
 * illustrated manual, so beside other things it is folded to a few lines; the
 * height it folds to is up to the stylesheet (--fold).
 */
export function Description(props: { build: () => DocumentFragment; fold?: boolean }) {
  const { translate } = useI18n()
  const [open, setOpen] = createSignal(false)
  const [tooLong, setTooLong] = createSignal(false)
  let box: HTMLDivElement | undefined

  const measure = () => { if (box && !open()) setTooLong(!!props.fold && box.scrollHeight > box.clientHeight + 4) }
  // Pictures arrive later and change the height.
  const watcher = new ResizeObserver(measure)
  onCleanup(() => watcher.disconnect())

  return (
    <>
      <style>{descriptionCss}</style>
      <div ref={box} class="md-description" classList={{ folded: props.fold && !open(), fade: tooLong() && !open() }}>
        <div class="design-description" ref={element => {
          watcher.observe(element)
          createEffect(() => { element.replaceChildren(props.build()); queueMicrotask(measure) })
        }} />
      </div>
      <Show when={tooLong()}>
        <button class="md-design-link-button" aria-expanded={open()} onClick={() => setOpen(value => !value)}>{translate(open() ? 'dsgn_read_less' : 'dsgn_read_more')}</button>
      </Show>
    </>
  )
}
