// Sunrise, sunset and civil twilight from the NOAA solar calculator
// (declination + equation of time + hour angle), computed entirely on the
// device: no network, no API key, no location leaving the browser. That is
// why this exists instead of a weather API — the ride-time overlay needs a
// sunset time, and a free weather endpoint would cost a request, a key and a
// privacy trade for one number a formula already gives.
//
// The reference day is the *local* calendar date of the input Date (read via
// getFullYear/getMonth/getDate), so "the sunset of the day the rider is
// looking at" is computed even when the UTC date differs — at Japan's
// longitude the local day straddles the UTC date boundary. Results are
// absolute instants (Date), and the UI formats them through Intl.
//
// Sunrise/sunset use the standard -0.833° sun altitude (refraction plus the
// solar semi-diameter); civil dawn/dusk use -6°. When the sun never reaches
// the altitude on that day (midnight sun / polar night, or civil twilight at
// high latitudes) the corresponding field is null. Invalid coordinates or an
// invalid date return an all-null result rather than throwing, so a malformed
// route point can never break the sheet.

export interface SunTimes {
  sunrise: Date | null
  sunset: Date | null
  /** Civil twilight begins (sun at -6°), morning. */
  civilDawn: Date | null
  /** Civil twilight ends (sun at -6°), evening. */
  civilDusk: Date | null
}

const SUN_ALTITUDE_DEG = -0.833
const CIVIL_ALTITUDE_DEG = -6
const DAY_MS = 86_400_000
const JD_UNIX_EPOCH = 2440587.5 // Julian day of 1970-01-01T00:00:00Z
const DEG = Math.PI / 180

function allNull(): SunTimes {
  return { sunrise: null, sunset: null, civilDawn: null, civilDusk: null }
}

// Event time for one sun altitude, in minutes after 00:00 UTC of the
// reference day; may fall outside [0, 1440] near the date line, which is
// correct — the absolute instant is what matters. Returns null when the sun
// never reaches the altitude that day.
function eventMinutes(hourAngleDeg: number | null, lngDeg: number, eqTimeMin: number, rising: boolean): number | null {
  if (hourAngleDeg === null) return null
  const lngCorrection = 4 * lngDeg // minutes: each degree of longitude is 4 minutes
  const utcMinutes = 720 - lngCorrection - eqTimeMin + (rising ? -hourAngleDeg * 4 : hourAngleDeg * 4)
  return utcMinutes
}

export function computeSunTimes(date: Date, latDeg: number, lngDeg: number): SunTimes {
  if (!Number.isFinite(latDeg) || !Number.isFinite(lngDeg)) return allNull()
  if (Math.abs(latDeg) > 90 || Math.abs(lngDeg) > 180) return allNull()
  if (!(date instanceof Date) || !Number.isFinite(date.getTime())) return allNull()

  // Local calendar date of the input, evaluated at 00:00 UTC of that date.
  const jd = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY_MS + JD_UNIX_EPOCH
  const t = (jd - 2451545) / 36525 // Julian centuries since J2000

  // Geometric mean longitude and anomaly of the sun (degrees).
  const l0 = (((280.46646 + t * (36000.76983 + t * 0.0003032)) % 360) + 360) % 360
  const m = 357.52911 + t * (35999.05029 - 0.0001537 * t)
  const e = 0.016708634 - t * (0.000042037 + 0.0000001267 * t)
  const mRad = m * DEG
  // Equation of center (degrees).
  const c = Math.sin(mRad) * (1.914602 - t * (0.004817 + 0.000014 * t))
    + Math.sin(2 * mRad) * (0.019993 - 0.000101 * t)
    + Math.sin(3 * mRad) * 0.000289
  // Apparent longitude (degrees).
  const trueLong = l0 + c
  const omega = 125.04 - 1934.136 * t
  const lambda = trueLong - 0.00569 - 0.00478 * Math.sin(omega * DEG)

  // Obliquity and declination (radians → degrees).
  const seconds = 21.448 - t * (46.815 + t * (0.00059 - t * 0.001813))
  const obliquity = 23 + (26 + seconds / 60) / 60 + 0.00256 * Math.cos(omega * DEG)
  const decl = Math.asin(Math.sin(obliquity * DEG) * Math.sin(lambda * DEG)) / DEG

  // Equation of time (minutes).
  const y = Math.tan(obliquity * DEG / 2) ** 2
  const l0Rad = l0 * DEG
  const eqTime = 4 / DEG * (
    y * Math.sin(2 * l0Rad)
    - 2 * e * Math.sin(mRad)
    + 4 * e * y * Math.sin(mRad) * Math.cos(2 * l0Rad)
    - 2 * y * y * Math.sin(4 * l0Rad)
    - 1.25 * e * e * Math.sin(2 * mRad)
  )

  const latRad = latDeg * DEG
  const declRad = decl * DEG
  // Hour angle at a given sun altitude h: cos H = (sin h − sin φ sin δ) / (cos φ cos δ).
  const hourAngle = (hDeg: number): number | null => {
    const cosH = (Math.sin(hDeg * DEG) - Math.sin(latRad) * Math.sin(declRad)) / (Math.cos(latRad) * Math.cos(declRad))
    if (!Number.isFinite(cosH) || cosH > 1 || cosH < -1) return null
    return Math.acos(cosH) / DEG
  }

  const baseMs = (jd - JD_UNIX_EPOCH) * DAY_MS
  const toDate = (minutes: number | null): Date | null =>
    minutes === null ? null : new Date(baseMs + minutes * 60_000)

  const sunH = hourAngle(SUN_ALTITUDE_DEG)
  const civilH = hourAngle(CIVIL_ALTITUDE_DEG)
  return {
    sunrise: toDate(eventMinutes(sunH, lngDeg, eqTime, true)),
    sunset: toDate(eventMinutes(sunH, lngDeg, eqTime, false)),
    civilDawn: toDate(eventMinutes(civilH, lngDeg, eqTime, true)),
    civilDusk: toDate(eventMinutes(civilH, lngDeg, eqTime, false)),
  }
}
