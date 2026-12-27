// Google AdSense manual ad slots, public home/top page only (docs/adsense.md).
// The IDs arrive as build-time env vars (VITE_*, see .env.example); this module
// is the single place that decides whether a value is usable. Anything that
// does not match the expected format resolves to null, and a null slot renders
// the PR fallback instead of a broken <ins> — and without the publisher ID no
// slot is live at all, so the AdSense loader script is never fetched.
//
// Manual placement only: nothing here enables auto ads, anchor or overlay ads
// (no enable_page_level_ads anywhere — see buildAdsenseScriptUrl).

/** The only host the AdSense loader is ever fetched from. */
export const ADSENSE_SCRIPT_ORIGIN = 'https://pagead2.googlesyndication.com'

/** AdSense issues publisher IDs as `ca-pub-` + 16 digits. */
export const ADSENSE_PUBLISHER_ID_PATTERN = /^ca-pub-\d{16}$/

/** Slot IDs are plain numbers (AdSense issues 10-digit ones). */
export const ADSENSE_SLOT_ID_PATTERN = /^\d{1,10}$/

/** The build-time env values the ads read (all VITE_-prefixed). */
export interface AdsenseEnv {
  VITE_ADSENSE_PUBLISHER_ID?: string
  VITE_ADSENSE_SLOT_HOME_1?: string
  VITE_ADSENSE_SLOT_HOME_2?: string
}

/** Valid publisher ID or null; whitespace around the value is ignored. */
export function parsePublisherId(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return ADSENSE_PUBLISHER_ID_PATTERN.test(trimmed) ? trimmed : null
}

/** Valid slot ID or null; whitespace around the value is ignored. */
export function parseSlotId(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return ADSENSE_SLOT_ID_PATTERN.test(trimmed) ? trimmed : null
}

// Pure helpers take the env explicitly so node:test can exercise them without
// a bundler; in the app the default is import.meta.env (undefined under node).
function readEnvValue(env: AdsenseEnv | undefined, key: keyof AdsenseEnv): unknown {
  return env === undefined ? import.meta.env?.[key] : env[key]
}

/** The configured publisher ID, or null when unset/malformed. */
export function resolvePublisherId(env?: AdsenseEnv): string | null {
  return parsePublisherId(readEnvValue(env, 'VITE_ADSENSE_PUBLISHER_ID'))
}

/** One manual slot on the home page: a valid slot ID, or null = PR fallback. */
export interface HomeAdSlots {
  home1: string | null
  home2: string | null
}

// A slot goes live only when the publisher ID is valid too — without it the
// adsbygoogle.js?client= URL would be broken, so both slots fall back to PR.
export function resolveHomeAdSlots(env?: AdsenseEnv): HomeAdSlots {
  if (!resolvePublisherId(env)) return { home1: null, home2: null }
  return {
    home1: parseSlotId(readEnvValue(env, 'VITE_ADSENSE_SLOT_HOME_1')),
    home2: parseSlotId(readEnvValue(env, 'VITE_ADSENSE_SLOT_HOME_2')),
  }
}

// True only when the publisher ID is valid: the single case in which the
// AdSense loader script may be fetched at all.
export function isAdsenseEnabled(env?: AdsenseEnv): boolean {
  return resolvePublisherId(env) !== null
}

// Loader URL for a valid publisher ID. Deliberately nothing else: no
// enable_page_level_ads, so auto/anchor/overlay ads stay off.
export function buildAdsenseScriptUrl(publisherId: string): string {
  return `${ADSENSE_SCRIPT_ORIGIN}/pagead/js/adsbygoogle.js?client=${encodeURIComponent(publisherId)}`
}
