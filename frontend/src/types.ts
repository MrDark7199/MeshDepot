/**
 * How a design is named outside the server: an opaque public id, never the
 * database rowid. That one is sequential, so a link to a design told its reader
 * how many others exist and invited them to try the neighbours.
 */
export type DesignID = string

/** All possible source platforms for 3D print designs. */
export type SourcePlatform = 'thingiverse' | 'printables' | 'makerworld' | 'thangs' | 'cults3d' | 'myminifactory' | 'manual'

export interface User {
  /** Opaque public id - the account is addressed by this in every route. */
  id: string
  email: string | null
  name: string
  admin: boolean
  must_change_password: boolean
  /** The server demands a second factor and this account has none yet. */
  second_factor_setup_required?: boolean
  language?: string
  avatar_url?: string | null
  /** The account's own stylesheet, applied to the document on login and reload. */
  custom_css?: string
  /** How dates are written for this account; '' follows the display language. */
  date_format?: string
}

export interface Tag {
  id: number
  name: string
  color: string
}

export interface DesignImage {
  id: number
  design_id: DesignID
  path: string
  sort_order: number
  is_cover: boolean
  created_at?: string
}

/** An individual file stored within a design version. */
export interface DesignFileEntry {
  id: number
  design_file_id: number
  filename: string
  path: string
  size_bytes: number
  created_at?: string
  /** Where the file sits inside its version - the folder and the name. */
  relative_path?: string
  /** Content hash, the same figure the sync compares versions by. */
  file_hash?: string
  /** Print parameters read from a sliced file or a 3MF project. */
  gcode_meta?: GcodeMeta
}

/**
 * Normalized print parameters of a sliced file (only the fields present).
 *
 * Both FDM and resin settings ride in the same field, which is why `kind`
 * exists: it selects which half is filled in. Rows written before resin support
 * carry no `kind` and are FDM.
 */
export interface GcodeMeta {
  kind?: 'resin'
  layer_height?: number
  print_time?: string
  slicer?: string
  // - FDM (G-code, 3MF) -
  /** Plates of a 3MF project, only when there are several. */
  plates?: number
  first_layer_height?: number
  nozzle_temp?: number
  bed_temp?: number
  infill?: number
  filament_used_g?: number
  filament_used_m?: number
  nozzle_diameter?: number
  filament_type?: string
  // - Resin (MSLA) -
  exposure_time?: number
  bottom_exposure_time?: number
  bottom_layers?: number
  light_off_time?: number
  lift_height?: number
  lift_speed?: number
  bottom_lift_height?: number
  bottom_lift_speed?: number
  retract_speed?: number
  resin_volume?: number
  resin_weight?: number
  resin_cost?: number
  layer_count?: number
  resolution_x?: number
  resolution_y?: number
  pixel_size?: number
  display_width?: number
  display_height?: number
  anti_aliasing?: number
  material?: string
  printer?: string
}

/** A version snapshot of a design's files. */
export interface DesignFile {
  id: number
  design_id: DesignID
  version: string
  filename: string
  path: string
  size_bytes?: number
  file_count?: number
  is_current: number
  notes?: string
  created_at: string
  /** Individual files within this version */
  entries?: DesignFileEntry[]
  /** Every folder of this version, the ones still without a file included. */
  folders?: string[]
}

/**
 * A link that hands a design to someone without an account (GET
 * /designs/{id}/links). The token is the whole credential, so it is only ever
 * shown to the owner.
 */
export interface ShareLink {
  id: number
  token: string
  /** null: runs until it is deleted. */
  expires_at?: string | null
  last_used_at?: string | null
  view_count: number
  created_at: string
  /** 1 when the expiry has passed; the server refuses it either way. */
  expired?: number
}

/** What the sign-in page offers. */
export interface SsoInfo {
  enabled: boolean
  name: string
  /** false when only administrators may still use a password. */
  password_login: boolean
  /** Whether signing in with nothing but a passkey is offered. */
  passkeys: boolean
  /** The administrator of this fresh installation has no name and password yet. */
  setup?: boolean
}

export type SecondFactorMethod = 'passkey' | 'totp'

/** A sign-in that lacks only its second factor. */
export interface SecondStep {
  pending_token: string
  methods: SecondFactorMethod[]
  remember?: boolean
}

/** What the administrator allows and demands. */
export interface SignInSecurity {
  totp: boolean
  passkeys: boolean
  required: boolean
}

export interface Passkey {
  id: number
  name: string
  /** The host name it was made for, the only one it works at. */
  address: string
  created_at: string
  last_used_at: string | null
}

/** The own account's second factors. */
export interface OwnSecurity {
  allowed: SignInSecurity
  totp_enabled: boolean
  passkeys: Passkey[]
  /** How many are left. */
  recovery_codes: number
  after_sso: boolean
  has_password: boolean
  /** Whether adding a factor asks for the password. */
  confirm_adding: boolean
}

/** The own account's connection to the single sign-on provider. */
export interface OwnSso {
  enabled: boolean
  name: string
  linked: boolean
  email: string
  linked_at: string
  /** false for an account that was made by a sign-in. */
  has_password: boolean
  can_unlink: boolean
}

export interface SsoSettings {
  enabled: boolean
  name: string
  issuer: string
  client_id: string
  /** "***" when one is stored. */
  client_secret: string
  auto_create: boolean
  link_by_email: boolean
  admin_group: string
  group_claim: string
  password_login: boolean
  from_environment: boolean
  redirect_url: string
}

/** A share link as the account settings list it: with the design it points at. */
export interface UserShareLink extends ShareLink {
  design_id: DesignID
  design_name: string
}

export interface DesignShare {
  id: number
  shared_with_name: string
  shared_with_email: string
  created_at?: string
}

export interface Collection {
  id: number
  name: string
  description?: string
  cover_path?: string
  design_count?: number
  /** Set when the collection mirrors one on a platform, empty for own ones. */
  source_platform?: string
  /** Hidden collections are kept out of the filter and design details; the
   *  collection tab still shows them so they can be unhidden. 0/1 from SQLite. */
  is_hidden?: boolean
  created_at?: string
  updated_at?: string
}

export interface Design {
  id: DesignID
  name: string
  description?: string
  /** German display translations (DeepL); name/description hold canonical English */
  name_de?: string | null
  description_de?: string | null
  source_url?: string
  source_platform?: SourcePlatform
  /** JSON list of files the platform did not hand out, empty for none. */
  missing_files?: string
  /** i18n key for why an update check cannot run; empty when it can. */
  sync_blocked_reason?: string
  source_id?: string
  cover_path?: string
  category?: string
  license?: string
  author?: string
  rating?: number
  print_time_minutes?: number
  notes?: string
  created_at?: string
  updated_at?: string
  /** Attached by index query */
  tags?: Tag[]
  current_file_id?: number
  current_version?: string
  filename?: string
  size_bytes?: number
  file_count?: number
  /** Set when this design was shared with the current user */
  is_shared?: boolean
  shared_by_name?: string
  is_hidden?: boolean
  /** Full data from /designs/{id} */
  images?: DesignImage[]
  collections?: Collection[]
  shares?: DesignShare[]
  /** The reader's own fields with this design's values; never another user's. */
  custom_fields?: CustomField[]
}

export interface QueueItem {
  id: number
  design_id?: DesignID
  design_name?: string
  source_url?: string
  platform?: string
  /** An import brings a new design in; an update checks one already here. Both
   *  wait in the same queue, since both fetch from the same platforms. */
  kind?: 'import' | 'update'
  status: 'pending' | 'running' | 'done' | 'failed'
  error_msg?: string
  retry_count: number
  progress?: number
  current_step?: string | null
  step_current?: number | null
  step_total?: number | null
  /** How many attempts a job gets, so the display can say "2 of 3". */
  max_retries?: number
  /** The platform is resting after repeated anti-bot blocks. */
  queue_blocked?: boolean
  /** The platform was paused by hand. */
  queue_paused?: boolean
}

/**
 * A queue row as rendered in the grid. Optimistic placeholders (negative id,
 * created the moment a download is triggered, before the server row exists)
 * carry no `retry_count` yet.
 */
export type DownloadJob = Omit<QueueItem, 'retry_count'> & { retry_count?: number }

/**
 * Pause/block state of one platform's download queue (GET /queue/blocks and the
 * admin settings `queue_blocks`). `paused` is the manual admin switch; `blocked`
 * is the automatic anti-bot/rate-limit pause that lifts by itself at `until`.
 */
export interface QueueBlock {
  platform: string
  paused: boolean
  blocked: boolean
  until?: string
  reason?: string
  since?: string
}

/** A stored credential set for one source platform (GET /users/{id}/platform-accounts). */
export interface PlatformAccount {
  id: number
  platform: string
  username?: string | null
  token?: string | null
  created_at?: string
  updated_at?: string
}

/** Payload of POST /imports/share/preview - the design behind a share link. */
export interface SharedPreview {
  /** The link as the queue will name it. */
  url: string
  host: string
  name: string
  author: string
  source_platform: string
  version: string
  file_count: number
  size_bytes: number
  image_count: number
  has_description: boolean
  has_license: boolean
  /** A data: address, or empty. */
  cover: string
  existing: { id: DesignID; name: string } | null
}

/** Payload of GET /designs/check-url - whether the URL is already in the library. */
export interface UrlCheckResult {
  exists: boolean
  design?: Pick<Design, 'id' | 'name'>
}

/** One entry of GET /designs/sync-status - an update check in flight. */
export interface SyncJob {
  id: number
  design_id: DesignID
  design_name?: string
  status: 'pending' | 'running' | 'done' | 'failed'
  progress?: number
  current_step?: string | null
  step_current?: number | null
  step_total?: number | null
  /** On a `done` job: the source is closed to this account, the design is untouched. */
  error_msg?: string
}

/**
 * What the sync buttons of the account settings need to decide whether they may
 * be offered (GET /users/{id}/sync-state). The cooldowns live on the server, and
 * a queue that is still being filled looks empty for a moment - a button reading
 * only its own countdown would reopen in the middle of the run it just started.
 */
export interface SyncState {
  has_accounts: boolean
  library_cooldown_seconds: number
  update_all_cooldown_seconds: number
  downloads_pending: number
  syncs_pending: number
  queue_busy: boolean
}

/**
 * One entry in the notification bell. Server rows (GET /users/{id}/notifications)
 * have a positive id; locally generated feedback (sync done/failed, bulk download
 * summary) carries `local: true` and a negative id so it can be removed client-side.
 */
export interface AppNotification {
  id: number
  title: string
  body?: string
  created_at: string
  read_at?: string | null
  local?: boolean
  /** Severity, used by the bell badge and list styling. Defaults to info. */
  level?: 'info' | 'error'
}

/** Live sync phase of one design, shown as a category label on the card. */
export interface SyncStep {
  step: string
  cur: number
  tot: number
}

/** Per-design state of a running update check, as shown on the card/row. */
export type SyncStatus = 'queued' | 'syncing' | 'updated' | 'no_change' | 'error'

export interface Filters {
  source_platform: string
  tag_ids: number[]
  shared_only: boolean
  show_hidden: boolean
  /** Values on the user's own fields, keyed by field id. */
  custom?: Record<string, string>
}

/** A field a user defined for themselves; the same on every one of their designs. */
export interface CustomField {
  id: number
  name: string
  field_type: 'text' | 'int' | 'float' | 'boolean' | 'select' | 'multiselect'
  /** The choices of a select; empty for every other type. */
  options: string[]
  position?: number
  /** Only present when read through a design. */
  value?: string
  /** 1 when the field was added to the design being read, 0 when it was not. */
  present?: number
  /** How many designs carry this field; only sent when listing the definitions. */
  usage_count?: number
}

export type CustomFieldInput = Pick<CustomField, 'name' | 'field_type' | 'options'>
