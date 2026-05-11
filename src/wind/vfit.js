// Per-circle wind estimator, velocity-space circle fit.
//
// Physical model: with constant airspeed V and wind (wx, wy), each
// fix's ground velocity is
//   (gx, gy) = V·(sin h, cos h) + (wx, wy)
// As heading h sweeps through 360°, (gx, gy) traces a circle of
// radius V centered at (wx, wy). Fitting that circle recovers wind
// vector (its center) AND airspeed (its radius), no priors required.
//
// Robust to: asymmetric piloting (more time at one heading than
//   another doesn't move the circle's center, just clusters the
//   points around part of it), bank-angle variation, time-step
//   non-uniformity. The fit weights each fix equally regardless of
//   distribution.
// Sensitive to: airspeed variation (scatters points off the circle,
//   fit residual grows). Paragliders without active pitch input have
//   nearly constant airspeed so this is rarely a problem.
// Degenerate cases: if heading coverage is < 180° the points lie on
//   an arc and the fit is ill-conditioned (multiple circles fit).
//   Our circle detection requires ≥360° accumulated track, so this
//   is fine for any single emitted measurement.
//
// Algebra (Kasa 1976): expand (gx-cx)²+(gy-cy)²=r², rearrange to
//   2·cx·gx + 2·cy·gy + (r² - cx² - cy²) = gx² + gy²
// which is linear in (a=2cx, b=2cy, c=r²-cx²-cy²). Solve 3x3 normal
// equations for (a, b, c), recover cx=a/2, cy=b/2, r=√(c+cx²+cy²).
// Wind = (cx, cy), airspeed = r.

import {WindModel} from './windModel.js'

const MAX_WIND_FIT = 30
const MIN_AIRSPEED = 5
const MAX_AIRSPEED = 25
const FIT_RES_MAX  = 4                // m/s; reject if residual scatter > this


export class VfitModel extends WindModel {
  static modelName       = 'vfit'
  static diagnostic      = true
  static qualityMaxRatio = 1.0

  // Algebraic circle fit (Kasa) over (gx, gy) for fixes [i0, i0+n).
  // Returns null on degenerate / poor-fit cases.
  fitForCircle(i0, n, t, ele, gx, gy, _trackHd, _meanRate, qMetric) {
    // Normal equations for [a,b,c]ᵀ such that a·x + b·y + c = x² + y².
    // M = Σ [x², xy, x; xy, y², y; x, y, 1],  rhs = Σ [(x²+y²)·x; ·y; ·1].
    let sx=0, sy=0, sxx=0, syy=0, sxy=0, s1=0
    let sxxx_pyy=0, syxx_pyy=0, sxx_pyy=0
    for (let k = 0; k < n; k++) {
      const x = gx[i0 + k]
      const y = gy[i0 + k]
      const r2 = x * x + y * y
      sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y; s1 += 1
      sxxx_pyy += x * r2
      syxx_pyy += y * r2
      sxx_pyy  += r2
    }
    // 3x3 system M · [a, b, c] = rhs (factor of 2 absorbed into a,b later).
    // M = [[sxx, sxy, sx], [sxy, syy, sy], [sx, sy, s1]]
    // rhs = [sxxx_pyy, syxx_pyy, sxx_pyy]
    const m = [sxx, sxy, sx, sxy, syy, sy, sx, sy, s1]
    const r = [sxxx_pyy, syxx_pyy, sxx_pyy]
    const sol = solve3x3(m, r)
    if (!sol) return null
    const cx = 0.5 * sol[0]
    const cy = 0.5 * sol[1]
    const r2 = sol[2] + cx * cx + cy * cy
    if (r2 <= 0) return null
    const airspeed = Math.sqrt(r2)
    if (airspeed < MIN_AIRSPEED || MAX_AIRSPEED < airspeed) return null
    const windMag = Math.hypot(cx, cy)
    if (MAX_WIND_FIT <= windMag) return null

    // Residual scatter: how far each point deviates from the fitted
    // circle. Large residual means airspeed wasn't constant or the
    // fit picked up something other than the wind+airspeed model.
    let sumSq = 0
    for (let k = 0; k < n; k++) {
      const dx = gx[i0 + k] - cx
      const dy = gy[i0 + k] - cy
      const d = Math.hypot(dx, dy) - airspeed
      sumSq += d * d
    }
    const rms = Math.sqrt(sumSq / n)
    if (FIT_RES_MAX < rms) return null

    // Wind in our blowing-toward convention: ground vel = airspeed +
    // wind, so the center of the velocity circle IS the wind vector
    // in blowing-toward components. No sign flip needed.
    const wx = cx
    const wy = cy

    // Quality: combine turn-rate uniformity with fit residual.
    const quality = estimateQuality(qMetric, rms)
    if (quality == 0) return null

    const tCenter = 0.5 * (t[i0] + t[i0 + n - 1])
    const altMid  = ele[i0 + (n >> 1)]

    return {tCenter, alt: altMid, wx, wy, quality, i0, n}
  }
}


// Solve 3x3 linear system M · x = r by Gauss elimination with partial
// pivoting. M is row-major flat array of length 9; r is length 3.
// Returns length-3 array or null if singular.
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


// Quality 1..5 from turn-rate uniformity and circle-fit RMS residual.
// Tighter circle-uniformity and lower residual → higher quality.
const estimateQuality = (circleQ, rms) => {
  let q = 5
  if (0.2 < circleQ) q = 4
  if (0.3 < circleQ) q = 3
  if (0.4 < circleQ) q = 2
  if (0.5 < circleQ) q = 1
  if (0.7 < circleQ) return 0
  if (2 < rms) q -= 1                        // poor fit penalty
  if (rms < 0.5) q += 1                      // tight fit bonus
  if (q < 0) q = 0
  if (5 < q) q = 5
  return q
}
