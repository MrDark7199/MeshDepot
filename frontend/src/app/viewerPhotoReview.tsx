import { Show } from 'solid-js'
import type { Setter } from 'solid-js'
import type { StlViewerModalProps } from '../components/StlViewer'
import { Icon } from '../components/Icon'

export interface PhotoReviewDeps {
  props: StlViewerModalProps
  translate: (key: any, params?: any) => string
  photoMode: () => 'off' | 'aim' | 'review'
  setPhotoMode: Setter<'off' | 'aim' | 'review'>
  photoUrl: () => string | null
  photoSaving: () => boolean
  photoSaved: () => boolean
  photoError: () => boolean
  downloadPhoto: () => void
  addPhotoToDesign: () => void
  exitPhoto: () => void
}

/** The photo tool's review step: preview, download, add to the gallery. */
export function photoReview(deps: PhotoReviewDeps) {
  const { props, translate, photoMode, setPhotoMode, photoUrl, photoSaving, photoSaved, photoError,
    downloadPhoto, addPhotoToDesign, exitPhoto } = deps
  return (
    <Show when={photoMode() === 'review' && photoUrl()}>
      <div class="md-viewer-review">
        <div class="md-pop" role="dialog" aria-label={translate('viewer_photo_title')}>
          <h2 class="md-h2">{translate('viewer_photo_title')}</h2>
          <img src={photoUrl()!} alt="" />
          <Show when={photoError()}><p class="bad" role="alert">{translate('viewer_photo_failed')}</p></Show>
          <div class="md-viewer-actions">
            <button class="md-btn quiet" onClick={() => setPhotoMode('aim')}><Icon name="refresh" size={16} />{translate('viewer_photo_retake')}</button>
            <span class="md-spacer" />
            <button class="md-btn quiet" onClick={exitPhoto}>{translate('viewer_photo_done')}</button>
            <button class="md-btn" onClick={downloadPhoto}><Icon name="download" size={16} />{translate('viewer_photo_download')}</button>
            <Show when={props.onSaveImage}>
              <button class="md-btn primary" onClick={addPhotoToDesign} disabled={photoSaving() || photoSaved()}>
                <Icon name={photoSaved() ? 'check' : 'plus'} size={16} />
                {photoSaved() ? translate('viewer_photo_added') : photoSaving() ? translate('viewer_photo_adding') : translate('viewer_photo_add')}
              </button>
            </Show>
          </div>
        </div>
      </div>
    </Show>
  )
}
