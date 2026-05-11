// Per-circle wind estimator. Fix-count mean of ground velocity vectors.
//
//   wind = (1/N) Σ (gx[i], gy[i])
//
// Each fix in the circle contributes equally regardless of timestep.
// Differs from a closure (time-weighted) mean only when fix timesteps
// are non-uniform.

import {WindModel} from './windModel.js'

const MAX_WIND_FIT = 30


export class MeanModel extends WindModel {
  static modelName       = 'mean'
  static diagnostic      = true
  // paraglider bank modulation gives 2-3x sailplane variance
  static qualityMaxRatio = 2.0

  // Fix-count mean of (gx, gy) over circle samples [i0, i0+n).
  fitForCircle(i0, n, t, ele, gx, gy, _trackHd, _meanRate, qMetric) {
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
}


const estimateQuality = circleQ => {
  if (circleQ < 0.4) return 5
  if (circleQ < 0.6) return 4
  if (circleQ < 0.8) return 3
  if (circleQ < 1.0) return 2
  if (circleQ < 1.4) return 1
  return 0
}
