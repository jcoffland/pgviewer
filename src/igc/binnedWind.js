// Per-circle wind estimator. Heading-binned algebraic circle fit
// in velocity space.
//
// Builds on the vfit idea (each fix's ground velocity is a point on
// a circle of radius=airspeed centered at wind, so fit the circle
// and report its center as wind) but removes the density bias that
// vfit's raw algebraic fit suffers from.
//
// The bias: when the pilot spends more time at one heading (e.g.
// pushing upwind to reduce drift), more GPS fixes cluster at that
// part of the velocity-circle. Algebraic least-squares minimizes
// residuals weighted by point density, so the fit center gets pulled
// toward the cluster. The recovered wind is biased opposite the
// true wind direction.
//
// The fix: bin fixes by heading first. Each occupied bin contributes
// one representative point (the mean of fixes in that bin). With ≤1
// representative per bin, density information is removed — a heading
// the pilot lingered at counts the same as a heading they swept
// through quickly. Algebraic circle fit on the bin representatives
// then recovers the geometric center without piloting bias.

const FULL_CIRCLE       = 2 * Math.PI
const MIN_CIRCLE_FIXES  = 9
const QUALITY_MAX_RATIO = 1.0
const MAX_WIND_FIT      = 30
const MAX_DT_AVG        = 2.0
const MAX_DT_STEP       = 3.0
const MIN_AIRSPEED      = 5
const MAX_AIRSPEED      = 25
const FIT_RES_MAX       = 4
const N_BINS            = 18                // 20° per bin
const MIN_OCCUPIED_BINS = 8


export const fitCirclesInSegmentBinned = (a, b, t, ele, gx, gy, trackHd) => {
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

    const fit = binnedForCircle(a + head, nUsed, t, ele, gx, gy, trackHd, qMetric)
    if (!fit) {head += 1; continue}

    out.push(fit)
    suspend = (nUsed >> 2) || 1
    head    = head + 1
  }

  return out
}


// Bin fixes by heading, take per-bin mean ground velocity, fit a
// circle to the bin representatives. Wind = circle center.
const binnedForCircle = (i0, n, t, ele, gx, gy, trackHd, qMetric) => {
  // Accumulate per-bin sums.
  const sumX  = new Float64Array(N_BINS)
  const sumY  = new Float64Array(N_BINS)
  const count = new Int32Array(N_BINS)
  for (let k = 0; k < n; k++) {
    const i = i0 + k
    let h = trackHd[i]
    // wrapBearing into [0, 2π)
    h = h % FULL_CIRCLE
    if (h < 0) h += FULL_CIRCLE
    const bin = Math.floor(h / FULL_CIRCLE * N_BINS) % N_BINS
    sumX[bin] += gx[i]
    sumY[bin] += gy[i]
    count[bin]++
  }

  // Build representative points from occupied bins.
  let nb = 0
  const xs = new Float64Array(N_BINS)
  const ys = new Float64Array(N_BINS)
  for (let b = 0; b < N_BINS; b++) {
    if (count[b] == 0) continue
    xs[nb] = sumX[b] / count[b]
    ys[nb] = sumY[b] / count[b]
    nb++
  }
  if (nb < MIN_OCCUPIED_BINS) return null

  // Algebraic circle fit (Kasa) over the bin representatives.
  // Same 3x3 system as vfitWind.js; duplicated here for module
  // independence.
  let sx=0, sy=0, sxx=0, syy=0, sxy=0
  let s_x_r2=0, s_y_r2=0, s_r2=0
  for (let k = 0; k < nb; k++) {
    const x = xs[k], y = ys[k]
    const r2 = x * x + y * y
    sx += x; sy += y
    sxx += x * x; syy += y * y; sxy += x * y
    s_x_r2 += x * r2
    s_y_r2 += y * r2
    s_r2   += r2
  }
  const M = [sxx, sxy, sx, sxy, syy, sy, sx, sy, nb]
  const r = [s_x_r2, s_y_r2, s_r2]
  const sol = solve3x3(M, r)
  if (!sol) return null
  const cx = 0.5 * sol[0]
  const cy = 0.5 * sol[1]
  const r2 = sol[2] + cx * cx + cy * cy
  if (r2 <= 0) return null
  const airspeed = Math.sqrt(r2)
  if (airspeed < MIN_AIRSPEED || MAX_AIRSPEED < airspeed) return null
  const windMag = Math.hypot(cx, cy)
  if (MAX_WIND_FIT <= windMag) return null

  // Residual scatter on bin reps.
  let sumSq = 0
  for (let k = 0; k < nb; k++) {
    const dx = xs[k] - cx
    const dy = ys[k] - cy
    const d = Math.hypot(dx, dy) - airspeed
    sumSq += d * d
  }
  const rms = Math.sqrt(sumSq / nb)
  if (FIT_RES_MAX < rms) return null

  const wx = cx
  const wy = cy
  const quality = estimateQuality(qMetric, rms)
  if (quality == 0) return null

  const tCenter = 0.5 * (t[i0] + t[i0 + n - 1])
  const altMid  = ele[i0 + (n >> 1)]

  return {tCenter, alt: altMid, wx, wy, quality, i0, n}
}


const solve3x3 = (M, r) => {
  const a = [M[0], M[1], M[2], r[0],
             M[3], M[4], M[5], r[1],
             M[6], M[7], M[8], r[2]]
  for (let p = 0; p < 3; p++) {
    let pr = p
    let pv = Math.abs(a[p * 4 + p])
    for (let k = p + 1; k < 3; k++) {
      const v = Math.abs(a[k * 4 + p])
      if (pv < v) {pv = v; pr = k}
    }
    if (pv < 1e-12) return null
    if (pr != p)
      for (let c = 0; c < 4; c++) {
        const tmp = a[p * 4 + c]
        a[p * 4 + c] = a[pr * 4 + c]
        a[pr * 4 + c] = tmp
      }
    const inv = 1 / a[p * 4 + p]
    for (let c = 0; c < 4; c++) a[p * 4 + c] *= inv
    for (let k = 0; k < 3; k++) {
      if (k == p) continue
      const f = a[k * 4 + p]
      if (f == 0) continue
      for (let c = 0; c < 4; c++) a[k * 4 + c] -= f * a[p * 4 + c]
    }
  }
  return [a[3], a[7], a[11]]
}


const estimateQuality = (circleQ, rms) => {
  let q = 5
  if (0.2 < circleQ) q = 4
  if (0.3 < circleQ) q = 3
  if (0.4 < circleQ) q = 2
  if (0.5 < circleQ) q = 1
  if (0.7 < circleQ) return 0
  if (2 < rms) q -= 1
  if (rms < 0.5) q += 1
  if (q < 0) q = 0
  if (5 < q) q = 5
  return q
}


const wrapPi = a => {
  while (a >  Math.PI) a -= FULL_CIRCLE
  while (a <= -Math.PI) a += FULL_CIRCLE
  return a
}
