// The first-visit guide card's show/hide decision, kept pure so node:test can
// pin it without a browser: a visitor who has never seen the card gets it, a
// visitor whose dismissal is stored does not, and storage that is unavailable
// (blocked partition, embedded webview) fails open — showing an introduction
// again is harmless, hiding it from a first-time visitor is the failure #57
// is about. The storage is injected so tests can hand in a fake.

import type { KeyValueStorage } from './types.ts'

export const FIRST_VISIT_GUIDE_KEY = 'cycload_intro_seen'

/**
 * True while the first-visit guide should render: nothing stored yet, or a
 * stored value other than the dismissal marker. A storage that throws (or is
 * absent) reads as "not dismissed", so the guide still appears.
 */
export function shouldShowFirstVisitGuide(storage?: KeyValueStorage | null) {
  try {
    return storage?.getItem(FIRST_VISIT_GUIDE_KEY) !== '1'
  } catch {
    return true
  }
}

/**
 * Persist the dismissal so later visits skip the card. Never throws: a blocked
 * storage just means the card returns on the next visit, which is the same
 * fail-open as the read.
 */
export function markFirstVisitGuideSeen(storage?: KeyValueStorage | null) {
  try {
    storage?.setItem(FIRST_VISIT_GUIDE_KEY, '1')
  } catch { /* Storage may be unavailable. */ }
}
