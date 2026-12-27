import { useEffect, useState } from 'react'
import type { LatLng } from '../lib/types.ts'

// Opening a panel must not ask for location. `getCurrentPosition` would
// prompt, so the origin only moves off the map centre when the permission is
// already granted; a dismissed prompt leaves it exactly where it was.
// Shared by the NearbyReports and PopularRoads panels so both pick the same
// origin under the same rule.
export function useGrantedLocation(open: boolean) {
  const [locatedAt, setLocatedAt] = useState<LatLng | null>(null)
  useEffect(() => {
    if (!open) return
    const permissions = navigator.permissions
    if (!permissions?.query || !navigator.geolocation) return
    let cancelled = false
    permissions.query({ name: 'geolocation' }).then((status) => {
      if (cancelled || status.state !== 'granted') return
      navigator.geolocation.getCurrentPosition(
        ({ coords }) => { if (!cancelled) setLocatedAt({ lat: coords.latitude, lng: coords.longitude }) },
        () => { /* Keep the map centre; the list is still useful from here. */ },
        { enableHighAccuracy: true, timeout: 5000, maximumAge: 60000 },
      )
    }).catch(() => { /* Permissions API unavailable; use the map centre. */ })
    return () => { cancelled = true }
  }, [open])
  return locatedAt
}
