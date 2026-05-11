// Abstract base for thermal-core estimation models. Each concrete model
// is a subclass that overrides `estimate(track)` to write the six
// per-fix core fields onto the track:
//
//   coreX, coreY        — predicted core position in the air-mass
//                         frame, expressed as a displacement (m) from
//                         the pilot's current position.
//   coreStrength        — predicted W at the core (m/s).
//   coreRadius          — predicted column radius R (m).
//   coreVar             — fit-quality variance for selection / shading
//                         (smaller = tighter fit). 0 disables shading.
//   coreResid           — W_predicted_at_pilot − W_observed (m/s).
//
// All six are Float32Arrays of length track.lat.length, NaN outside any
// thermal segment.

export class ThermalModel {
  // Short identifier used in the model dropdown and in
  // track.thermalModels[].name. Subclasses set this.
  static modelName = 'unknown'

  // false for production models (`flow`, `tgrad`, `whar`); true for
  // models kept around only for cross-validation / diagnostic
  // comparison (`id`, `pkfit`, `naive`).
  static diagnostic = false

  // Subclass implements: writes coreX, coreY, coreStrength, coreRadius,
  // coreVar, coreResid onto `track`. May early-exit when `track.windX`
  // is missing or `track.thermals` is empty; in that case it must still
  // produce six NaN-filled arrays so downstream consumers see the
  // canonical shape.
  estimate(_track) {
    throw new Error(`${this.constructor.name}.estimate() not implemented`)
  }

  // Convenience for subclasses: allocate the six core* arrays, all NaN,
  // for a track of length n.
  static emptyFields(n) {
    return {
      coreX:        new Float32Array(n).fill(NaN),
      coreY:        new Float32Array(n).fill(NaN),
      coreStrength: new Float32Array(n).fill(NaN),
      coreRadius:   new Float32Array(n).fill(NaN),
      coreVar:      new Float32Array(n).fill(NaN),
      coreResid:    new Float32Array(n).fill(NaN),
    }
  }

  // Convenience for subclasses: store the six fields onto `track`.
  static writeFields(track, fields) {
    track.coreX        = fields.coreX
    track.coreY        = fields.coreY
    track.coreStrength = fields.coreStrength
    track.coreRadius   = fields.coreRadius
    track.coreVar      = fields.coreVar
    track.coreResid    = fields.coreResid
  }
}
