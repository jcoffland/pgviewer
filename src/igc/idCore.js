// Identity thermal model — designed for visual A/B comparison of wind
// algorithms. The "thermal" estimate is intentionally trivial:
//
//   - core column = (lat, lon) center-of-mass of the segment's fixes,
//     ignoring altitude
//   - core line = COM drifted by integrated wind (∫wind dt) from
//     segment start
//   - radius = fixed ID_RADIUS (default 100 m)
//
// Run once per available wind model. The only thing that varies
// between identity-thermal renderings is which wind model produces
// the drift, so cylinders side-by-side show wind contribution alone.
//
// Output shape matches the other core models (coreX, coreY,
// coreStrength, coreRadius, coreVar, coreResid as Float32Array of
// length n) so the existing renderer code reads them unchanged.
// coreX/Y are per-fix offsets (in meters) from track.lat[i]/lon[i],
// matching the convention used by ekf/lsq/grad.

const R_EARTH   = 6371000
const ID_RADIUS = 100


// Compute identity-model core fields for a given wind series.
// Returns {coreX, coreY, coreStrength, coreRadius, coreVar, coreResid}.
// windX / windY are length-n Float32Array (per-fix wind, NaN where
// unknown). For identity drift integration, NaN winds are treated
// as zero contribution (drift integrand is 0 over those intervals).
export const computeIdentityCore = (track, windX, windY) => {
  const n = track.lat.length
  const coreX        = new Float32Array(n).fill(NaN)
  const coreY        = new Float32Array(n).fill(NaN)
  const coreStrength = new Float32Array(n).fill(NaN)
  const coreRadius   = new Float32Array(n).fill(NaN)
  const coreVar      = new Float32Array(n).fill(NaN)
  const coreResid    = new Float32Array(n).fill(NaN)

  if (n < 2 || !track.thermals?.length)
    return {coreX, coreY, coreStrength, coreRadius, coreVar, coreResid}

  const lat0    = track.lat[n >> 1]
  const cosLat0 = Math.cos(lat0)

  for (const [a, b] of track.thermals) {
    // COM in lat/lon (unweighted mean).
    let sumLat = 0, sumLon = 0
    for (let i = a; i <= b; i++) {
      sumLat += track.lat[i]
      sumLon += track.lon[i]
    }
    const m      = b - a + 1
    const comLat = sumLat / m
    const comLon = sumLon / m

    // Mean climb rate for color/strength.
    let sumClimb = 0, nClimb = 0
    for (let i = a; i <= b; i++) {
      const c = track.climb[i]
      if (Number.isFinite(c)) {sumClimb += c; nClimb++}
    }
    const meanClimb = nClimb ? sumClimb / nClimb : 0

    // Integrate wind from segment start, trapezoidal. Cumulative drift
    // at fix i is the integral of wind from t[a] to t[i] in meters.
    let driftX = 0, driftY = 0
    for (let i = a; i <= b; i++) {
      if (a < i) {
        const dt    = track.t[i] - track.t[i - 1]
        const wxAvg = avg(windX[i - 1], windX[i])
        const wyAvg = avg(windY[i - 1], windY[i])
        driftX += wxAvg * dt
        driftY += wyAvg * dt
      }
      // Convert COM (lat/lon) to per-fix offset (meters), add drift.
      const offX = (comLon - track.lon[i]) * cosLat0 * R_EARTH + driftX
      const offY = (comLat - track.lat[i])           * R_EARTH + driftY
      coreX[i]        = offX
      coreY[i]        = offY
      coreStrength[i] = meanClimb
      coreRadius[i]   = ID_RADIUS
      coreVar[i]      = 1
      coreResid[i]    = 0
    }
  }

  return {coreX, coreY, coreStrength, coreRadius, coreVar, coreResid}
}


// Average of two values; NaN treated as 0 so trapezoidal integration
// degrades gracefully when one endpoint lacks a wind estimate.
const avg = (a, b) => {
  const av = Number.isFinite(a) ? a : 0
  const bv = Number.isFinite(b) ? b : 0
  return 0.5 * (av + bv)
}
