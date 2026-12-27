import { useEffect, useRef } from 'react'
import { useI18n } from './I18nProvider.tsx'
import { buildAdsenseScriptUrl, resolvePublisherId } from '../lib/adsense.ts'
import { BRANCHEAD_URL, JOUHOU_URL, OYSTER_URL } from '../lib/links.ts'

// The AdSense loader is one <script> per page no matter how many slots are on
// it, so the in-flight load is cached module-wide: the first slot that scrolls
// near the viewport injects it, the second reuses the same promise.
let adsenseLoader: Promise<void> | null = null

function loadAdsenseScript(publisherId: string): Promise<void> {
  if (!adsenseLoader) {
    adsenseLoader = new Promise<void>((resolve, reject) => {
      const script = document.createElement('script')
      script.src = buildAdsenseScriptUrl(publisherId)
      script.async = true
      script.crossOrigin = 'anonymous'
      script.onload = () => resolve()
      script.onerror = () => {
        // A blocked or failed loader (ad blocker, offline) must not retry in a
        // loop: forget the promise so a later slot may try once more, and leave
        // the reserved box empty rather than rendering a broken ad.
        adsenseLoader = null
        reject(new Error('adsense loader failed'))
      }
      document.head.appendChild(script)
    })
  }
  return adsenseLoader
}

interface AdSlotProps {
  /** A valid slot ID, or null when this slot shows the PR fallback instead. */
  slotId: string | null
}

// One manual ad slot. The label directly above the box is exactly 「広告» (PR
// for the fallback) — the stealth-marketing rule allows nothing else there.
// The box reserves its height in CSS, so neither the ad loading late nor the
// fallback swapping in shifts the layout.
export default function AdSlot({ slotId }: AdSlotProps) {
  const { t } = useI18n()
  const boxRef = useRef<HTMLDivElement>(null)
  const pushedRef = useRef(false)
  const publisherId = resolvePublisherId()
  // A live ad needs both IDs; resolveHomeAdSlots already guarantees this, but a
  // malformed combination must never emit a broken <ins>, so fall back to PR.
  const live = slotId !== null && publisherId !== null

  // Lazy load: the loader script is fetched only once the slot is near the
  // viewport (IntersectionObserver), so first paint is never blocked by it.
  // With no valid slot the effect returns before any network access, so an
  // unconfigured site never loads pagead2.googlesyndication.com at all.
  useEffect(() => {
    if (!live || !slotId || !publisherId) return
    const box = boxRef.current
    if (!box) return
    const push = () => {
      if (pushedRef.current) return
      pushedRef.current = true
      loadAdsenseScript(publisherId)
        .then(() => {
          const win = window as unknown as { adsbygoogle?: Record<string, unknown>[] }
          win.adsbygoogle = win.adsbygoogle ?? []
          win.adsbygoogle.push({})
        })
        .catch(() => { /* loader blocked/failed: keep the reserved box empty */ })
    }
    if (typeof IntersectionObserver === 'undefined') {
      push()
      return
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        observer.disconnect()
        push()
      }
    }, { rootMargin: '200px' })
    observer.observe(box)
    return () => observer.disconnect()
  }, [live, slotId, publisherId])

  if (!live) {
    return (
      <div className="ad-slot">
        <span className="ad-label">{t('ads.pr')}</span>
        <div className="ad-box ad-pr">
          <p className="ad-pr-title">{t('ads.prTitle')}</p>
          <ul className="ad-pr-links">
            <li><a href={JOUHOU_URL} target="_blank" rel="noopener">{t('ads.prJouhou')}</a></li>
            <li><a href={OYSTER_URL} target="_blank" rel="noopener">{t('ads.prOyster')}</a></li>
            <li><a href={BRANCHEAD_URL} target="_blank" rel="noopener">{t('ads.prBranchead')}</a></li>
          </ul>
        </div>
      </div>
    )
  }

  return (
    <div className="ad-slot">
      <span className="ad-label">{t('ads.label')}</span>
      <div className="ad-box" ref={boxRef}>
        <ins
          className="adsbygoogle"
          style={{ display: 'block' }}
          data-ad-client={publisherId}
          data-ad-slot={slotId}
          data-ad-format="auto"
          data-full-width-responsive="true"
        />
      </div>
    </div>
  )
}
