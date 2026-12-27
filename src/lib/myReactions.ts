// The rider's own 👍/✗ per segment, kept in localStorage so a returning
// visitor sees which segments they already reacted to (a small badge on the
// map). This is display-only state, independent of the server's 1-person-1-
// segment vote: the server re-derives "mine" from the segment-scoped HMAC.
// Kept pure (storage injected) so node:test can pin it.

import { REACTION_EMOJIS, type ReactionEmoji } from './reactions.ts'
import type { KeyValueStorage } from './types.ts'

export const MY_REACTIONS_KEY = 'cycload_my_reactions'

function isReactionEmoji(value: unknown): value is ReactionEmoji {
  return typeof value === 'string' && (REACTION_EMOJIS as readonly string[]).includes(value)
}

/** Read the stored map { segment_key: emoji }. Unreadable/corrupt storage reads as empty. */
export function readMyReactions(storage?: KeyValueStorage | null): Record<string, ReactionEmoji> {
  try {
    const parsed = JSON.parse(storage?.getItem(MY_REACTIONS_KEY) || '{}')
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const result: Record<string, ReactionEmoji> = {}
    for (const [key, value] of Object.entries(parsed)) {
      if (isReactionEmoji(value)) result[key] = value
    }
    return result
  } catch {
    return {}
  }
}

function writeMyReactions(map: Record<string, ReactionEmoji>, storage?: KeyValueStorage | null) {
  try {
    storage?.setItem(MY_REACTIONS_KEY, JSON.stringify(map))
  } catch { /* Storage may be unavailable; the badge is best-effort. */ }
}

/** Record that this device reacted `emoji` on `segmentKey` (post or swap). */
export function saveMyReaction(segmentKey: string, emoji: ReactionEmoji, storage?: KeyValueStorage | null): Record<string, ReactionEmoji> {
  const map = readMyReactions(storage)
  map[segmentKey] = emoji
  writeMyReactions(map, storage)
  return map
}

/** Forget the device's reaction on `segmentKey` (cancel). */
export function removeMyReaction(segmentKey: string, storage?: KeyValueStorage | null): Record<string, ReactionEmoji> {
  const map = readMyReactions(storage)
  delete map[segmentKey]
  writeMyReactions(map, storage)
  return map
}
