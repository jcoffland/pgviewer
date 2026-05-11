// Naive baseline. **Diagnostic only.** Ignores all spatial structure:
// each thermal-segment fix's "core" is set to the pilot's own position,
// with strength = the pilot's measured netto rate and a fixed 300m
// radius. When evaluated as W·exp(-ρ²/R²) at another pilot's position
// this gives a Gaussian bump around B's location with B's measured
// climb as the peak — i.e. "I'm climbing at W right now and assume the
// surrounding ~300m of air is climbing in the same Gaussian envelope".
//
// Used as a floor reference in thermal-validate.mjs: any real position-
// based model has to beat naive to demonstrate it's recovering position-
// dependent information rather than just the gross thermal-on/off signal.

import {ThermalModel} from './thermalModel.js'


const R_FIXED = 300


export class NaiveModel extends ThermalModel {
  static modelName  = 'naive'
  static diagnostic = true

  estimate() {
    const track  = this.track
    const fields = ThermalModel.emptyFields(this.n)
    if (track.thermals) {
      const climb = track.climb
      const sink  = NaiveModel.SINK_CONST
      const {coreX, coreY, coreStrength, coreRadius, coreVar, coreResid} = fields
      for (const [a, b] of track.thermals) {
        for (let i = a; i <= b; i++) {
          const c = climb[i]
          if (!Number.isFinite(c)) continue
          coreX[i]        = 0
          coreY[i]        = 0
          coreStrength[i] = c + sink
          coreRadius[i]   = R_FIXED
          coreVar[i]      = 1               // unit weight; renderer requires > 0
          coreResid[i]    = 0
        }
      }
    }
    ThermalModel.writeFields(track, fields)
  }
}
