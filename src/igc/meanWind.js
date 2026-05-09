// Per-circle wind estimator. Fix-count mean of ground velocity vectors.
//
//   wind = (1/N) Σ (gx[i], gy[i])
//
// Each fix in the circle contributes equally regardless of timestep.
// Differs from closure (which is time-weighted mean = displacement
// over period) when fix timesteps are non-uniform.
//
// Same circle detection and quality gates as the other estimators.

const FULL_CIRCLE       = 2 * Math.PI
const MIN_CIRCLE_FIXES  = 9
const QUALITY_MAX_RATIO = 2.0           // paraglider bank modulation gives 2-3x sailplane variance
const MAX_WIND_FIT      = 30
const MAX_DT_AVG        = 2.0
const MAX_DT_STEP       = 3.0


export const fitCirclesInSegmentMean = (a, b, t, ele, gx, gy, trackHd) => {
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

    const fit = meanForCircle(a + head, nUsed, t, ele, gx, gy, qMetric)
    if (!fit) {head += 1; continue}

    out.push(fit)
    suspend = (nUsed >> 2) || 1
    head    = head + 1
  }

  return out
}


// Fix-count mean of (gx, gy) over circle samples [i0, i0+n).
const meanForCircle = (i0, n, t, ele, gx, gy, qMetric) => {
  let sx = 0, sy = 0
  for (let k = 0; k < n; k++) {sx += gx[i0 + k]; sy += gy[i0 + k]}
  const wx = sx / n
  const wy = sy / n
  if (MAX_WIND_FIT <= Math.hypot(wx, wy)) return null

  const quality = estimateQuality(qMetric)
  if (quality == 0) return null

  const tCenter = 0.5 * (t[i0] + t[i0 + n - 1])
  const altMid  = ele[i0 + (n >> 1)]

  return {tCenter, alt: altMid, wx, wy, quality, i0, n}
}


const estimateQuality = circleQ => {
  if (circleQ < 0.4) return 5
  if (circleQ < 0.6) return 4
  if (circleQ < 0.8) return 3
  if (circleQ < 1.0) return 2
  if (circleQ < 1.4) return 1
  return 0
}


const wrapPi = a => {
  while (a >  Math.PI) a -= FULL_CIRCLE
  while (a <= -Math.PI) a += FULL_CIRCLE
  return a
}
