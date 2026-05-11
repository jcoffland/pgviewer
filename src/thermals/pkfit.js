// pkfit — peak-fit core estimation in air-frame (wind-corrected).
// **Diagnostic only** — kept for cross-validation against the active
// production models.
//
// Premise: when the pilot is climbing fastest, they are at (or very near)
// the thermal core. Strong-lift fixes therefore mark core positions. Use
// every positive-lift fix, weighted by lift^LIFT_POWER, to estimate the
// core trajectory as a sliding lift-weighted centroid in time over
// air-frame pilot positions.
//
// Why air-frame matters: the core is essentially stationary in the
// air-mass while the pilot circles around it, so in air-frame the
// centroid of high-lift fixes locks onto the core position rather than
// chasing the pilot. After the pilot exits the core, the in-window
// high-lift fixes (still at the air-frame core position) keep the
// centroid anchored there for ~W_HALF seconds. In ground-frame, that
// stationary air-frame point translates into a wind-drifting core —
// exactly the right behavior when we have no new lift info: "the core
// keeps drifting with the wind".
//
// Per thermal segment:
//   1. Trim to wind-available range, build per-fix air-frame positions
//      by accumulating wind-corrected steps.
//   2. Compute netto rates.
//   3. For each output fix k, the predicted core at k is the weighted
//      mean of (px, py) over a ±W_HALF time window with weights = lift^p.
//      The window slides across the thermal so the core estimate evolves
//      smoothly along the climb.
//   4. R fixed at 300m. W via local netto-median back-projection through
//      the W·exp(-ρ²/R²) Gaussian lift profile (same recipe as tgrad).

import {ThermalModel} from './thermalModel.js'


const W_HALF       = 45      // ± time-window half-width for both
                             // position estimation and W back-projection
const LIFT_POWER   = +((typeof process != 'undefined' && process.env &&
                        process.env.PKFIT_LIFT_POWER) || 8)
const R_FIXED      = 300
const W_MIN        = 0.3
const R_MIN_FIXES  = 3
const MIN_FIXES    = 4


export class PkfitModel extends ThermalModel {
  static modelName  = 'pkfit'
  static diagnostic = true

  estimate() {
    const track  = this.track
    const fields = ThermalModel.emptyFields(this.n)
    if (!track.thermals || !track.windX) {
      ThermalModel.writeFields(track, fields)
      return
    }
    const {coreX, coreY, coreStrength, coreRadius, coreVar, coreResid} = fields
    for (const seg of track.thermals)
      this.runSegment(seg[0], seg[1],
                      coreX, coreY, coreStrength, coreRadius, coreVar, coreResid)
    ThermalModel.writeFields(track, fields)
  }

  runSegment(a, b, coreX, coreY, coreStrength, coreRadius, coreVar, coreResid) {
    const [a2, b2] = this.trimToWind(a, b)
    if (a2 == null) return
    const m = b2 - a2 + 1
    if (m < MIN_FIXES) return

    // Air-frame pilot positions: p_0 = (0, 0), p_{k+1} = p_k + air_step_k.
    const stepX = new Float64Array(m - 1)
    const stepY = new Float64Array(m - 1)
    this.computeAirSteps(a2, b2, stepX, stepY)
    const netto = this.computeNettoRate(a2, b2)

    const px = new Float64Array(m)
    const py = new Float64Array(m)
    for (let k = 0; k < m - 1; k++) {
      px[k + 1] = px[k] + stepX[k]
      py[k + 1] = py[k] + stepY[k]
    }

    const r2 = R_FIXED * R_FIXED
    for (let k = 0; k < m; k++) {
      // Sliding lift^LIFT_POWER-weighted centroid over ±W_HALF.
      const wLo = Math.max(0,     k - W_HALF)
      const wHi = Math.min(m - 1, k + W_HALF)
      let sumW = 0, sumX = 0, sumY = 0
      for (let j = wLo; j <= wHi; j++) {
        const w = netto[j]
        if (!(w > 0)) continue
        const wt = Math.pow(w, LIFT_POWER)
        sumW += wt
        sumX += wt * px[j]
        sumY += wt * py[j]
      }
      if (sumW <= 0) continue
      const xc = sumX / sumW
      const yc = sumY / sumW

      // Per-fix W from netto-median back-projection over ±W_HALF window.
      const wEstimates = []
      for (let j = wLo; j <= wHi; j++) {
        const w = netto[j]
        if (w < W_MIN) continue
        const dxw = px[j] - xc
        const dyw = py[j] - yc
        const d2 = dxw * dxw + dyw * dyw
        if (r2 < d2) continue
        const wEst = w * Math.exp(Math.sqrt(d2) / R_FIXED)
        if (Number.isFinite(wEst) && 0 < wEst) wEstimates.push(wEst)
      }
      let W = 0
      if (R_MIN_FIXES <= wEstimates.length) {
        wEstimates.sort((a, b) => a - b)
        W = wEstimates[wEstimates.length >> 1]
      } else {
        for (let j = wLo; j <= wHi; j++)
          if (Number.isFinite(netto[j]) && W < netto[j]) W = netto[j]
        if (W <= 0) W = 0.5
      }

      const i = a2 + k
      const dx = xc - px[k]
      const dy = yc - py[k]
      const e  = Math.exp(-Math.sqrt(dx * dx + dy * dy) / R_FIXED)
      coreStrength[i] = W
      coreRadius[i]   = R_FIXED
      coreX[i]        = dx
      coreY[i]        = dy
      coreVar[i]      = 1               // unit weight; renderer requires > 0
      coreResid[i]    = W * e - netto[k]
    }
  }
}
