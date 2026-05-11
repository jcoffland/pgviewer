// Per-circle wind estimator. Closed-form 3-parameter cosine fit,
// optionally with a Bayesian prior on airspeed.
//
// Physical model: with constant airspeed and uniform wind, ground
// speed at heading h is
//
//   gs(h) = airspeed + W·cos(h - φ)
//         = airspeed + wx·sin(h) + wy·cos(h)
//
// where (wx, wy) are wind components in blowing-toward east/north.
// Linear in (airspeed, wy, wx) → 3x3 normal equations.
//
// Bayesian airspeed prior: when AIRSPEED_PRIOR_SIGMA > 0, add a prior
// term (airspeed - AIRSPEED_PRIOR)² / σ² to the cost, weighted as
// Tikhonov regularization on the airspeed parameter. This biases
// implausible airspeed values back toward the expected range without
// constraining wind components. With σ = 1 m/s (paragliders cluster
// tightly around 10-12 m/s), the prior leaves clean fits essentially
// untouched and corrects pathological ones. Set AIRSPEED_PRIOR_SIGMA
// to 0 (or very large) to disable the prior.
//
// Same information as the 2D velocity-circle fit (vfit), reparameterized
// from cartesian to polar.

import {WindModel} from './windModel.js'

const MAX_WIND_FIT         = 30
const MIN_AIRSPEED         = 5
const MAX_AIRSPEED         = 25
const FIT_RES_MAX          = 4                // m/s; reject if residual scatter > this
const AIRSPEED_PRIOR       = 11               // m/s; paraglider expected airspeed
const AIRSPEED_PRIOR_SIGMA = 1                // m/s; prior std dev (0 disables)
const GPS_NOISE_SIGMA      = 0.5              // m/s; per-fix GPS velocity noise estimate


export class CosfitModel extends WindModel {
  static modelName       = 'cosfit'
  // paraglider bank modulation gives 2-3x sailplane variance
  static qualityMaxRatio = 2.0

  // 3-parameter linear cosine fit. trackHd[i] = atan2(gx, gy), measured
  // from north going clockwise toward east, so the unit heading vector
  // is (sin h, cos h) in (east, north) components. Ground speed under
  // constant airspeed and uniform wind:
  //   gs(h) = airspeed + (wind · unit_heading)
  //         = airspeed + wx·sin(h) + wy·cos(h)
  // where (wx, wy) are the east/north components of wind in our blowing-
  // toward convention. Linear in (airspeed, wy, wx) → 3x3 normal eqs.
  fitForCircle(i0, n, t, ele, gx, gy, trackHd, _meanRate, qMetric) {
    let s1 = n
    let sC = 0, sS = 0, sCC = 0, sSS = 0, sCS = 0
    let sG = 0, sGC = 0, sGS = 0
    for (let k = 0; k < n; k++) {
      const i = i0 + k
      const h = trackHd[i]
      const sH = Math.sin(h)
      const cH = Math.cos(h)
      const gs = Math.hypot(gx[i], gy[i])
      sC += cH; sS += sH
      sCC += cH * cH; sSS += sH * sH; sCS += cH * sH
      sG += gs; sGC += gs * cH; sGS += gs * sH
    }
    // M · [airspeed, wy, wx]ᵀ = r, with optional Tikhonov prior on
    // airspeed: cost gains λ·(airspeed - μ)² where λ = σ_noise²/σ_prior².
    // This adds λ to M[0][0] and λ·μ to r[0]. λ → 0 disables the prior.
    const lambda = AIRSPEED_PRIOR_SIGMA <= 0 ? 0
                  : (GPS_NOISE_SIGMA * GPS_NOISE_SIGMA)
                    / (AIRSPEED_PRIOR_SIGMA * AIRSPEED_PRIOR_SIGMA)
    const M = [s1 + lambda, sC,  sS,
               sC,          sCC, sCS,
               sS,          sCS, sSS]
    const r = [sG + lambda * AIRSPEED_PRIOR, sGC, sGS]
    const sol = solve3x3(M, r)
    if (!sol) return null
    const airspeed = sol[0]
    const wy = sol[1]
    const wx = sol[2]
    if (airspeed < MIN_AIRSPEED || MAX_AIRSPEED < airspeed) return null
    const windMag = Math.hypot(wx, wy)
    if (MAX_WIND_FIT <= windMag) return null

    // Residual scatter.
    let ss = 0
    for (let k = 0; k < n; k++) {
      const i = i0 + k
      const h = trackHd[i]
      const gs = Math.hypot(gx[i], gy[i])
      const pred = airspeed + wy * Math.cos(h) + wx * Math.sin(h)
      const d = gs - pred
      ss += d * d
    }
    const rms = Math.sqrt(ss / n)
    if (FIT_RES_MAX < rms) return null

    const quality = estimateQuality(qMetric, rms)
    if (quality == 0) return null

    const tCenter = 0.5 * (t[i0] + t[i0 + n - 1])
    const altMid  = ele[i0 + (n >> 1)]

    return {tCenter, alt: altMid, wx, wy, quality, i0, n}
  }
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
  if (0.4 < circleQ) q = 4
  if (0.6 < circleQ) q = 3
  if (0.8 < circleQ) q = 2
  if (1.0 < circleQ) q = 1
  if (1.4 < circleQ) return 0
  if (2 < rms) q -= 1
  if (rms < 0.5) q += 1
  if (q < 0) q = 0
  if (5 < q) q = 5
  return q
}
