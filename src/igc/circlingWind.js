// Per-circle wind estimator. Port of XCSoar's CirclingWind algorithm
// (src/Computer/Wind/CirclingWind.cpp), restricted to the GPS-only,
// no-TAS, no-gyroscope case which applies to paragliders.
//
// For each thermal segment, walk fix-by-fix accumulating signed track
// change. When the cumulative change exceeds 360° we have a candidate
// circle covering the most recent N samples. Quality-gate it on
// turn-rate uniformity, fit a cosine to the per-fix ground speed, and
// emit a {wx, wy, quality} measurement. After an accepted fit, skip
// n/4 samples (suspend) before evaluating the next circle.
//
// Differences from XCSoar that are noted in the code:
//  - tas = 0 always (no airspeed sensor on paragliders)
//  - no gyroscope path; angular rate from GPS track only
//  - no GPS latency compensation (our ground velocity and track come
//    from the same finite-difference of positions, so any uniform
//    GPS latency cancels)
//  - no roundness_skew in EstimateQuality (skew depends on
//    TAS + angular_rate_source, neither of which we have)

const FULL_CIRCLE       = 2 * Math.PI
const MIN_CIRCLE_FIXES  = 9                // strictly > 8, matches XCSoar
const QUALITY_MAX_RATIO = 1.0              // turn-rate uniformity floor
const MIN_LAST_DTRACK   = Math.PI / 1800   // 0.1° in rad
const MAX_WIND_FIT      = 30               // m/s; reject wild fits
const MAX_DT_AVG        = 2.0              // s; reject sparse circles overall
const MAX_DT_STEP       = 3.0              // s; reject any single large gap
const SEARCH_MIN_STEP   = Math.PI / 90     // 2° refinement floor
const MAX_OUTER_ITER    = 10
const INITIAL_FIT       = 10000


// Estimate circles within a single thermal segment [a, b].
// Returns array of {tCenter, alt, wx, wy, quality} for accepted fits.
// `gx[i], gy[i]` are per-fix ground velocity east/north (m/s).
// `track[i]` is per-fix heading in radians.
// `t[i]` is per-fix timestamp in seconds.
// `ele[i]` is per-fix altitude in meters (used to tag the measurement).
export const fitCirclesInSegment = (a, b, t, ele, gx, gy, trackHd) => {
  const out      = []
  const m        = b - a + 1
  if (m < MIN_CIRCLE_FIXES) return out

  // Per-fix angular rate (rad/s), from successive track differences.
  // angRate[k] is the change *into* fix k from fix k-1, divided by dt.
  // Stored at index k = 0..m-1; angRate[0] is undefined (left as 0).
  const angRate = new Float64Array(m)
  for (let k = 1; k < m; k++) {
    const i = a + k
    const dt = t[i] - t[i - 1]
    if (dt <= 0) {angRate[k] = 0; continue}
    angRate[k] = wrapPi(trackHd[i] - trackHd[i - 1]) / dt
  }

  // Sliding window: extend until |cumulative track| > 360°, then try
  // a fit. After acceptance, skip n/4 fixes (suspend). After rejection
  // or non-completion, advance head by 1 fix and retry.
  let head    = 0                            // index of oldest sample in window
  let suspend = 0
  while (head < m - MIN_CIRCLE_FIXES + 1) {
    if (0 < suspend) {head += suspend; suspend = 0; continue}

    // Walk forward from head, accumulating signed track delta.
    let cum   = 0
    let nUsed = 0
    for (let k = head + 1; k < m; k++) {
      const dTrack = wrapPi(trackHd[a + k] - trackHd[a + k - 1])
      cum += dTrack
      nUsed = k - head + 1
      if (Math.abs(cum) > FULL_CIRCLE) break
    }
    if (Math.abs(cum) <= FULL_CIRCLE) break    // ran out of segment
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

    // Step sanity gate. XCSoar requires per-step dt within 5% of avg
    // as a GPS-dropout detector, which is too strict for offline IGC
    // files that interleave 1s and 2s steps. We instead require:
    //   - avg dt ≤ MAX_DT_AVG (rules out very sparse circles)
    //   - max dt ≤ MAX_DT_STEP (rules out individual large gaps)
    // A circle with one 7s gap can't be trusted: the cosine fit treats
    // the single big-step sample as one normal data point, but the
    // glider rotated through ~150° during that gap, and the heading
    // recorded at the new fix is unrelated to what was happening
    // during most of the gap.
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

    const fit = calcWindForCircle(
      a + head, nUsed, cum, t, ele, gx, gy, trackHd, qMetric)
    if (!fit) {head += 1; continue}

    out.push(fit)
    suspend = (nUsed >> 2) || 1                // n/4, at least 1
    head    = head + 1                         // suspend applied next iter
  }

  return out
}


// Fit wind to a single closed circle starting at `i0`, spanning `n`
// samples and `circle` radians of cumulative track change. Returns
// null on rejection. XCSoar's CalcWind, ported.
const calcWindForCircle = (i0, n, circle, t, ele, gx, gy, trackHd, qMetric) => {
  // Per-fix ground speeds.
  const gs = new Float64Array(n)
  for (let k = 0; k < n; k++) gs[k] = Math.hypot(gx[i0 + k], gy[i0 + k])

  // last_step_fraction_excess: when the circle just crosses 360°, the
  // final dTrack overshoots; subtract the overshoot fraction of the
  // last sample's contribution from the means.
  const lastDTrack = wrapPi(trackHd[i0 + n - 1] - trackHd[i0 + n - 2])
  if (Math.abs(lastDTrack) < MIN_LAST_DTRACK) return null
  const excess     = wrapPi(circle - Math.sign(circle) * FULL_CIRCLE)
  const lastFracEx = 1 - (lastDTrack - excess) / lastDTrack

  // speed_offset = mean(gs)  [tas = 0 throughout]
  let sumGs = 0
  for (let k = 0; k < n; k++) sumGs += gs[k]
  const offset = (sumGs - gs[n - 1] * lastFracEx) / (n - lastFracEx)

  // wind_speed = (π/2) · mean(|gs - offset|)
  let sumAbs = 0
  for (let k = 0; k < n; k++) sumAbs += Math.abs(gs[k] - offset)
  let windSpeed = (sumAbs - Math.abs(gs[n - 1] - offset) * lastFracEx)
                / (n - lastFracEx)
  windSpeed *= Math.PI / 2
  if (MAX_WIND_FIT <= windSpeed) return null

  // Iterative phase search: 6 steps over circle.absolute(), refine by
  // halving until step < 2°. Min-of-sum-of-squared-residuals against
  // -cos(track - phase) curve.
  let mid     = Math.PI                              // start search at 180°
  let steps   = 6
  let stepW   = Math.abs(circle) / steps
  steps      += 1                                    // cover slight extra range
  let minFit  = INITIAL_FIT
  let iter    = MAX_OUTER_ITER
  while (SEARCH_MIN_STEP < stepW && 0 < iter--) {
    let probe = mid - stepW * (steps / 2)
    for (let s = 0; s <= steps; s++) {
      const f = fitCosine(i0, n, windSpeed, offset, probe, gs, trackHd)
      if (f < minFit) {minFit = f; mid = probe}
      probe += stepW
    }
    steps = 3
    stepW *= 0.5
  }
  if (INITIAL_FIT - 1 < minFit) return null          // didn't converge

  // XCSoar's wind_bearing is meteorological (direction wind is FROM).
  // The rest of our code uses blowing-toward (wind components added
  // to airspeed give ground velocity, equivalently subtracted from
  // ground velocity give airspeed). Flip sign on decomposition.
  const windBearing = wrapBearing(mid)
  const wx          = -windSpeed * Math.sin(windBearing)
  const wy          = -windSpeed * Math.cos(windBearing)
  const quality     = estimateQuality(qMetric, minFit)
  if (quality == 0) return null

  // Anchor measurement at the circle's center time and altitude.
  const tCenter = 0.5 * (t[i0] + t[i0 + n - 1])
  const altMid  = ele[i0 + (n >> 1)]

  return {tCenter, alt: altMid, wx, wy, quality, i0, n}
}


// Cosine fit residual: Σ (-cos(track - phase) - (gs - offset)/amp)².
// Amp normalization makes the metric (somewhat) amplitude-independent
// when amp > 1. Direct port of XCSoar's FitCosine.
const fitCosine = (i0, n, amp, offset, phase, gs, trackHd) => {
  let ss = 0
  const useAmp = 1 < amp
  for (let k = 0; k < n; k++) {
    const a = wrapBearing(trackHd[i0 + k] - phase)
    let d   = gs[k] - offset
    if (useAmp) d /= amp
    const r = -Math.cos(a) - d
    ss += r * r
  }
  return ss
}


// Map circle quality + cosine fit residual to integer 0..5. Direct
// port of XCSoar's EstimateQuality minus roundness_skew (which depends
// on TAS and angular_rate_source).
const estimateQuality = (circleQ, fitQ) => {
  let q = 5
  if (0.2 < circleQ) q = 4
  if (0.3 < circleQ) q = 3
  if (0.4 < circleQ) q = 2
  if (0.5 < circleQ) q = 1
  if (0.7 < circleQ) return 0
  if (10 < fitQ) q -= 1
  if (fitQ < 5)  q += 1
  if (fitQ < 1)  q += 1
  if (q < 0) q = 0
  if (5 < q) q = 5
  return q
}


// Wrap to (-π, π].
const wrapPi = a => {
  while (a >  Math.PI) a -= FULL_CIRCLE
  while (a <= -Math.PI) a += FULL_CIRCLE
  return a
}


// Wrap to [0, 2π).
const wrapBearing = a => {
  a = a % FULL_CIRCLE
  if (a < 0) a += FULL_CIRCLE
  return a
}
