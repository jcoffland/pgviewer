// Identity thermal model — **diagnostic only**, designed for visual A/B
// comparison of wind algorithms. The "thermal" estimate is intentionally
// trivial:
//
//   - core column = (lat, lon) center-of-mass of the segment's fixes,
//     ignoring altitude
//   - core line   = COM drifted by integrated wind (∫wind dt) from
//                   segment start
//   - radius      = fixed ID_RADIUS (default 100 m)
//
// Run once per available wind model: the only thing that varies between
// identity-thermal renderings is which wind model produces the drift,
// so cylinders side-by-side show wind contribution alone.

import {ThermalModel} from './thermalModel.js'


const R_EARTH   = 6371000
const ID_RADIUS = 100


export class IdModel extends ThermalModel {
  static modelName  = 'id'
  static diagnostic = true

  estimate() {
    const track  = this.track
    const n      = this.n
    const fields = ThermalModel.emptyFields(n)
    if (n < 2 || !track.thermals?.length || !track.windX) {
      ThermalModel.writeFields(track, fields)
      return
    }
    const {coreX, coreY, coreStrength, coreRadius, coreVar, coreResid} = fields
    const windX = track.windX, windY = track.windY
    const cosLat0 = this.cosLat0

    for (const [a, b] of track.thermals) {
      // Unweighted lat/lon COM.
      let sumLat = 0, sumLon = 0
      for (let i = a; i <= b; i++) {
        sumLat += track.lat[i]
        sumLon += track.lon[i]
      }
      const m      = b - a + 1
      const comLat = sumLat / m
      const comLon = sumLon / m

      // Mean climb rate for strength.
      let sumClimb = 0, nClimb = 0
      for (let i = a; i <= b; i++) {
        const c = track.climb[i]
        if (Number.isFinite(c)) { sumClimb += c; nClimb++ }
      }
      const meanClimb = nClimb ? sumClimb / nClimb : 0

      // Trapezoidal integration of wind from segment start. Cumulative
      // drift at fix i is ∫wind dt from t[a] to t[i] in metres.
      let driftX = 0, driftY = 0
      for (let i = a; i <= b; i++) {
        if (a < i) {
          const dt    = track.t[i] - track.t[i - 1]
          const wxAvg = this.avgFinite(windX[i - 1], windX[i])
          const wyAvg = this.avgFinite(windY[i - 1], windY[i])
          driftX += wxAvg * dt
          driftY += wyAvg * dt
        }
        coreX[i]        = (comLon - track.lon[i]) * cosLat0 * R_EARTH + driftX
        coreY[i]        = (comLat - track.lat[i])           * R_EARTH + driftY
        coreStrength[i] = meanClimb
        coreRadius[i]   = ID_RADIUS
        coreVar[i]      = 1
        coreResid[i]    = 0
      }
    }
    ThermalModel.writeFields(track, fields)
  }

  // Average of two values; NaN treated as 0 so trapezoidal integration
  // degrades gracefully when one endpoint lacks a wind estimate.
  avgFinite(a, b) {
    const av = Number.isFinite(a) ? a : 0
    const bv = Number.isFinite(b) ? b : 0
    return 0.5 * (av + bv)
  }
}
