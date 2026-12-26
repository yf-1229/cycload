// Where the Android app can be installed from (#43). The Play track is not
// public yet, so an unset URL keeps the web handoff in its 準備中 wording instead
// of telling a rider to install an app that has no listing to install from;
// publishing it is one build-time value (`VITE_PLAY_STORE_URL`), not a code
// change.
//
// Only an https listing on play.google.com is accepted: the value ends up in an
// href the browser opens, so a typo or a stale value must fail to "app not
// available yet" rather than point riders at a look-alike store page.
const PLAY_HOST = 'play.google.com'

function readEnv() {
  try {
    return import.meta.env?.VITE_PLAY_STORE_URL
  } catch {
    return undefined // Plain Node (tests): import.meta.env does not exist.
  }
}

// `value` is for tests; production reads the build-time constant. Typed unknown
// because tests also feed it non-strings to prove they are rejected.
export function playStoreUrl(value?: unknown): string | null {
  const raw = value === undefined ? readEnv() : value
  if (typeof raw !== 'string' || raw.trim() === '') return null
  let url
  try {
    url = new URL(raw.trim())
  } catch {
    return null
  }
  if (url.protocol !== 'https:' || url.hostname !== PLAY_HOST) return null
  return url.toString()
}
