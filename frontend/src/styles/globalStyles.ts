export const globalStyles = `
  /* 3D-viewer number fields sit in an always-dark panel; give the number a little air before the spinner. */
  .stlv-num::-webkit-inner-spin-button, .stlv-num::-webkit-outer-spin-button { margin-left: 7px; }
  @keyframes spin { to { transform: rotate(360deg); } }
  @keyframes toastIn { from { opacity: 0; transform: translateX(-50%) translateY(-12px); } to { opacity: 1; transform: translateX(-50%) translateY(0); } }

  /* - Mobile -------------------------------- */
  @media (max-width: 640px) {
    /* Grid */
    .stlv-main { padding: 16px 10px !important; }
    .stlv-grid { gap: 12px !important; }
    .stlv-card { width: calc(50vw - 19px) !important; min-width: 140px !important; }
    .stlv-card-cover { width: 100% !important; }
    /* Detail page: single column */
    .stlv-detail-grid { grid-template-columns: 1fr !important; }
    /* The design bar carries logo, name and the actions in one row, which does
       not fit a phone: let it wrap, and give up the sticky - on a small screen
       a bar of two or three rows is more in the way than it is useful. */
    .stlv-breadcrumb { position: static !important; top: auto !important; height: auto !important;
                       flex-wrap: wrap !important; padding: 10px 14px !important; row-gap: 8px !important; }
    /* Notification panel: respect screen edge */
    .stlv-notif-panel { width: min(320px, calc(100vw - 16px)) !important; right: -8px !important; }
    /* Modals */
    .stlv-modal { width: calc(100vw - 24px) !important; padding: 20px !important; }
    .stlv-modal-wide { width: 100vw !important; height: 100dvh !important; border-radius: 0 !important; }
  }
  @media (max-width: 400px) {
    .stlv-card { width: calc(100vw - 20px) !important; }
    .stlv-card-cover { height: 220px !important; }
  }
`
