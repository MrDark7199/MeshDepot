/** What a platform wants for a login. The texts are translated by platform name. */
export interface PlatformInfo {
  supportsAutoLogin: boolean
  requiresTotpSeed?: boolean
  requiresUsername?: boolean
  hasToken?: boolean
}

export const PLATFORM_INFO: Record<string, PlatformInfo> = {
  printables: { supportsAutoLogin: true, requiresTotpSeed: true, hasToken: false },
  thingiverse: { supportsAutoLogin: false, requiresUsername: true },
  makerworld: { supportsAutoLogin: true, requiresTotpSeed: true, hasToken: false },
  thangs: { supportsAutoLogin: true, hasToken: false },
  cults3d: { supportsAutoLogin: true, hasToken: true },
  myminifactory: { supportsAutoLogin: false, requiresUsername: true },
}

/**
 * Platforms whose automated login is currently blocked by anti-bot protection
 * (Thangs/Cults3D: Cloudflare Turnstile). They are listed without a way to set
 * them up; the wizard and the backend code stay intact for later.
 */
export const WIP_PLATFORMS = ['thangs', 'cults3d']
