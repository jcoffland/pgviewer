// Per-circle wind estimator. Resampling-based mean of velocity vectors.
//
// Per-fix mean of velocity vectors (the 'mean' estimator) is biased
// when the pilot's heading distribution is non-uniform — densely
// sampled headings dominate the average. This estimator removes that
// bias by resampling onto a uniform heading grid before averaging.
//
// Steps per accepted circle:
//   1. Determine turn direction sign(meanRate) (already from quality gate)
//   2. Walk fixes in time order, keeping only those whose per-step
//      heading change matches the turn direction. Drop momentary
//      heading reversals from GPS noise. Survivors are heading-
//      monotonic by construction.
//   3. Compute cumulative (unwrapped) heading from first survivor.
//      Pair with each survivor's (gx, gy).
//   4. Resample (gx, gy) onto N uniform cumulative-heading values via
//      linear interpolation between adjacent survivors. Each sample
//      represents the velocity at that heading position regardless of
//      how much wall-clock time the pilot spent near it.
//   5. Mean of the resampled vectors = wind estimate. Uniform sampling
//      removes the density bias.
//
// Robust to: asymmetric piloting (pilot lingering at one heading no
//   longer dominates the mean), bank-angle variation, single-fix GPS
//   heading noise (filtered by the reversal-drop step).
// Sensitive to: large airspeed variation within the circle (each
//   resampled point assumes airspeed is constant during the segment
//   it interpolates across).

const FULL_CIRCLE       = 2 * Math.PI
const MIN_CIRCLE_FIXES  = 9
const QUALITY_MAX_RATIO = 1.0
const MAX_WIND_FIT      = 30
const MAX_DT_AVG        = 2.0
const MAX_DT_STEP       = 3.0
const MIN_SURVIVORS     = 8                // after dropping reversals
const N_RESAMPLE        = 36               // uniform heading samples


export const fitCirclesInSegmentResampled = (a, b, t, ele, gx, gy, trackHd) => {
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

    let cum   = 0
    let nUsed = 0
    for (let k = head + 1; k < m; k++) {
      cum += wrapPi(trackHd[a + k] - trackHd[a + k - 1])
      nUsed = k - head + 1
      if (Math.abs(cum) > FULL_CIRCLE) break
    }
    if (Math.abs(cum) <= FULL_CIRCLE) break
    if (nUsed < MIN_CIRCLE_FIXES) {head += 1; continue}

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

    const fit = resampledForCircle(
      a + head, nUsed, t, ele, gx, gy, trackHd, meanRate, qMetric)
    if (!fit) {head += 1; continue}

    out.push(fit)
    suspend = (nUsed >> 2) || 1
    head    = head + 1
  }

  return out
}


// Drop heading reversals, resample to uniform heading grid, average.
const resampledForCircle = (i0, n, t, ele, gx, gy, trackHd, meanRate, qMetric) => {
  const sign = meanRate < 0 ? -1 : 1

  // Cumulative heading and surviving (gx, gy) per kept fix.
  // Always keep the first fix as the anchor (cumulative = 0).
  const cumH = new Float64Array(n)
  const xKeep = new Float64Array(n)
  const yKeep = new Float64Array(n)
  let nk = 1
  cumH[0]  = 0
  xKeep[0] = gx[i0]
  yKeep[0] = gy[i0]
  let cum = 0
  let lastHd = trackHd[i0]
  for (let k = 1; k < n; k++) {
    const dh = wrapPi(trackHd[i0 + k] - lastHd)
    if (sign * dh <= 0) continue                 // reversal or stall
    cum += dh
    cumH[nk]  = cum
    xKeep[nk] = gx[i0 + k]
    yKeep[nk] = gy[i0 + k]
    nk++
    lastHd = trackHd[i0 + k]
  }
  if (nk < MIN_SURVIVORS) return null

  // Total heading span covered by survivors. Should be close to ±360°.
  const span = cumH[nk - 1]
  if (Math.abs(span) < 1.5 * Math.PI) return null    // < 270° coverage

  // Resample at N uniform cumulative-heading values across [0, span].
  // For each sample target value u, find the bracketing survivors j-1, j
  // such that cumH[j-1] <= u <= cumH[j], then linearly interpolate.
  // Survivors are monotonic by construction (sign-checked above).
  let sx = 0, sy = 0
  let j = 1
  for (let s = 0; s < N_RESAMPLE; s++) {
    const u = (s + 0.5) * span / N_RESAMPLE         // mid-bin sampling
    while (j < nk - 1 && (cumH[j] - u) * sign < 0) j++
    const c0 = cumH[j - 1], c1 = cumH[j]
    const f = (u - c0) / (c1 - c0)
    sx += xKeep[j - 1] * (1 - f) + xKeep[j] * f
    sy += yKeep[j - 1] * (1 - f) + yKeep[j] * f
  }
  const wx = sx / N_RESAMPLE
  const wy = sy / N_RESAMPLE
  if (MAX_WIND_FIT <= Math.hypot(wx, wy)) return null

  const quality = estimateQuality(qMetric)
  if (quality == 0) return null

  const tCenter = 0.5 * (t[i0] + t[i0 + n - 1])
  const altMid  = ele[i0 + (n >> 1)]

  return {tCenter, alt: altMid, wx, wy, quality, i0, n}
}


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
