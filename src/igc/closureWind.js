// Per-circle wind estimator, closure variant. Same circle detection
// and quality gates as circlingWind.js (XCSoar port), but replaces
// the cosine fit with a geometric closure calculation:
//
//   wind = (pos_end - pos_start) / (t_end - t_start)
//
// In the air-mass frame the pilot's path over a closed circle returns
// to its starting point. In the ground frame, that closed loop is
// offset by wind drift over the circle period. The displacement from
// start to end of the circle is exactly wind × duration, regardless
// of how the airspeed varied during the circle.
//
// Tradeoffs vs cosine fit:
//   - Closure doesn't assume constant airspeed; cosine does. Paragliders
//     in turbulent thermals don't fly constant airspeed (pilot reactions,
//     wind shear, lift hits), so cosine overestimates wind on bumpy
//     circles. Closure is unaffected by airspeed variation.
//   - Closure uses only 2 data points (start and end position), so a
//     few meters of GPS noise on those single fixes translates directly
//     to wind error. Cosine averages over all fixes in the circle and
//     gets lower noise floor — when its model is correct.
//   - In practice both produce similar estimates on calm circles and
//     diverge on bumpy ones, where closure tends to be the more
//     physically meaningful answer.
//
// Quality scoring: we keep the same turn-rate uniformity quality
// metric (more uniform = higher quality), but drop the cosine-fit
// residual term since closure doesn't fit a curve. Floor quality at 1
// for accepted circles instead of relying on the cosine fit-quality
// bonus to bring weak circles to acceptable scores.

const FULL_CIRCLE       = 2 * Math.PI
const MIN_CIRCLE_FIXES  = 9                // strictly > 8, matches XCSoar
const QUALITY_MAX_RATIO = 1.0              // turn-rate uniformity floor
const MAX_WIND_FIT      = 30               // m/s; reject implausible drifts
const MAX_DT_AVG        = 2.0
const MAX_DT_STEP       = 3.0
const R_EARTH           = 6371000


// Estimate circles within a single thermal segment [a, b].
// Returns array of {tCenter, alt, wx, wy, quality, i0, n}.
// Direct displacement comes from lat/lon at the circle endpoints, so
// gx/gy/trackHd are needed only for circle detection and quality
// gating, not the wind calculation itself.
export const fitCirclesInSegmentClosure = (
    a, b, t, ele, lat, lon, cosLat0, gx, gy, trackHd) => {
  const out = []
  const m   = b - a + 1
  if (m < MIN_CIRCLE_FIXES) return out

  const angRate = new Float64Array(m)
  for (let k = 1; k < m; k++) {
    const dt = t[a + k] - t[a + k - 1]
    if (dt <= 0) {angRate[k] = 0; continue}
    angRate[k] = wrapPi(trackHd[a + k] - trackHd[a + k - 1]) / dt
  }

  let head    = 0
  let suspend = 0
  while (head < m - MIN_CIRCLE_FIXES + 1) {
    if (0 < suspend) {head += suspend; suspend = 0; continue}

    // Walk forward, accumulating signed track delta until > 360°.
    let cum   = 0
    let nUsed = 0
    for (let k = head + 1; k < m; k++) {
      cum += wrapPi(trackHd[a + k] - trackHd[a + k - 1])
      nUsed = k - head + 1
      if (Math.abs(cum) > FULL_CIRCLE) break
    }
    if (Math.abs(cum) <= FULL_CIRCLE) break
    if (nUsed < MIN_CIRCLE_FIXES) {head += 1; continue}

    // Quality gate: turn-rate uniformity.
    let sumRate = 0
    for (let k = 1; k < nUsed; k++) sumRate += angRate[head + k]
    const meanRate = sumRate / (nUsed - 1)
    if (Math.abs(meanRate) < 1e-6) {head += 1; continue}
    let maxDev = 0
    for (let k = 1; k < nUsed; k++) {
      const d = Math.abs(angRate[head + k] - meanRate)
      if (maxDev < d) maxDev = d
    }
    const qMetric = maxDev / Math.abs(meanRate)
    if (QUALITY_MAX_RATIO <= qMetric) {head += 1; continue}

    // Step sanity gate.
    const tFirst = t[a + head]
    const tLast  = t[a + head + nUsed - 1]
    const dtAvg  = (tLast - tFirst) / (nUsed - 1)
    if (dtAvg <= 0 || MAX_DT_AVG < dtAvg) {head += 1; continue}
    let maxStep = 0
    for (let k = 1; k < nUsed; k++) {
      const dt = t[a + head + k] - t[a + head + k - 1]
      if (maxStep < dt) maxStep = dt
    }
    if (MAX_DT_STEP < maxStep) {head += 1; continue}

    const fit = closureForCircle(
        a + head, nUsed, t, ele, lat, lon, cosLat0, qMetric)
    if (!fit) {head += 1; continue}

    out.push(fit)
    suspend = (nUsed >> 2) || 1
    head    = head + 1
  }

  return out
}


// Direct closure: wind = (pos_end - pos_start) / period, using lat/lon
// at the circle's first and last fix. Position is converted to local
// meters around the segment's midpoint via the same flat-Earth
// approximation used elsewhere in the pipeline.
const closureForCircle = (i0, n, t, ele, lat, lon, cosLat0, qMetric) => {
  const period = t[i0 + n - 1] - t[i0]
  if (period <= 0) return null
  const dx = (lon[i0 + n - 1] - lon[i0]) * cosLat0 * R_EARTH
  const dy = (lat[i0 + n - 1] - lat[i0])           * R_EARTH
  const wx = dx / period
  const wy = dy / period
  if (MAX_WIND_FIT <= Math.hypot(wx, wy)) return null

  const quality = estimateQuality(qMetric)
  if (quality == 0) return null

  const tCenter = 0.5 * (t[i0] + t[i0 + n - 1])
  const altMid  = ele[i0 + (n >> 1)]

  return {tCenter, alt: altMid, wx, wy, quality, i0, n}
}


// Quality from turn-rate uniformity only. No cosine fit residual to
// add, so the bonus/penalty in XCSoar's scheme is dropped — we just
// map qMetric to an integer 1..5.
const estimateQuality = circleQ => {
  if (circleQ < 0.2) return 5
  if (circleQ < 0.3) return 4
  if (circleQ < 0.4) return 3
  if (circleQ < 0.5) return 2
  if (circleQ < 0.7) return 1
  return 0
}


const wrapPi = a => {
  while (a >  Math.PI) a -= FULL_CIRCLE
  while (a <= -Math.PI) a += FULL_CIRCLE
  return a
}
