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

const R_EARTH = 6371000


export class ThermalModel {
  // Short identifier used in the model dropdown and in
  // track.thermalModels[].name. Subclasses set this.
  static modelName = 'unknown'

  // false for production models (`flow`, `tgrad`, `whar`); true for
  // models kept around only for cross-validation / diagnostic
  // comparison (`id`, `pkfit`, `naive`).
  static diagnostic = false

  // Per-fix sink offset added to the measured climb rate to recover
  // the air-mass vertical velocity (netto). Subclasses may override.
  static SINK_CONST = 1.5

  // Bound to one track. `n` and `cosLat0` are derived caches so every
  // method can read them without recomputing or threading through args.
  constructor(track) {
    this.track   = track
    this.n       = track.lat?.length || 0
    this.cosLat0 = this.n > 0 ? Math.cos(track.lat[this.n >> 1]) : 1
  }

  // Subclass implements: writes coreX, coreY, coreStrength, coreRadius,
  // coreVar, coreResid onto `this.track`. May early-exit when
  // `this.track.windX` is missing or `this.track.thermals` is empty;
  // in that case it must still produce six NaN-filled arrays so
  // downstream consumers see the canonical shape.
  estimate() {
    throw new Error(`${this.constructor.name}.estimate() not implemented`)
  }

  // Allocate the six core* arrays, all NaN, for a track of length n.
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

  // Store the six fields onto `track`.
  static writeFields(track, fields) {
    track.coreX        = fields.coreX
    track.coreY        = fields.coreY
    track.coreStrength = fields.coreStrength
    track.coreRadius   = fields.coreRadius
    track.coreVar      = fields.coreVar
    track.coreResid    = fields.coreResid
  }

  // Trim a segment's range to the largest subrange whose endpoints
  // have a finite wind estimate. Returns [null, null] if the whole
  // range is windless. The wind store interpolates over short gaps but
  // can't extrapolate past the first/last finite measurement, so we
  // drop those head/tail fixes before any air-frame math.
  trimToWind(a, b) {
    const wx = this.track.windX
    let i = a
    while (i <= b && !Number.isFinite(wx[i])) i++
    if (b < i) return [null, null]
    let j = b
    while (a <= j && !Number.isFinite(wx[j])) j--
    return [i, j]
  }

  // Per-fix netto rate (climb + constant sink). Non-finite climb
  // becomes 0 so consumers can integrate without NaN-propagation.
  computeNettoRate(a, b) {
    const climb = this.track.climb
    const m = b - a + 1
    const out = new Float64Array(m)
    const sink = this.constructor.SINK_CONST
    for (let k = 0; k < m; k++) {
      const c = climb[a + k]
      out[k] = Number.isFinite(c) ? c + sink : 0
    }
    return out
  }

  // Per-fix air-frame displacement step (ground delta minus wind drift),
  // shared by air-mass-frame thermal models (flow / tgrad / whar /
  // pkfit). Output: stepX[k], stepY[k] = air-frame displacement (m,
  // east/north) between fixes a+k and a+k+1 for k in [0, m-2). Wind
  // is linearly interpolated across NaN gaps inside the segment; gaps
  // that extend past the segment's end use the last finite neighbor.
  computeAirSteps(a, b, stepX, stepY) {
    const lat = this.track.lat, lon = this.track.lon, t = this.track.t
    const wx  = this.track.windX, wy = this.track.windY
    const cosLat0 = this.cosLat0
    const m   = b - a + 1
    const wxi = new Float64Array(m)
    const wyi = new Float64Array(m)
    let prev = a
    for (let k = 0; k < m; k++) {
      const i = a + k
      if (Number.isFinite(wx[i])) {
        wxi[k] = wx[i]; wyi[k] = wy[i]; prev = i
        continue
      }
      let nxt = i + 1
      while (nxt <= b && !Number.isFinite(wx[nxt])) nxt++
      if (b < nxt) {wxi[k] = wx[prev]; wyi[k] = wy[prev]; continue}
      const f = (i - prev) / (nxt - prev)
      wxi[k] = wx[prev] * (1 - f) + wx[nxt] * f
      wyi[k] = wy[prev] * (1 - f) + wy[nxt] * f
    }
    for (let k = 0; k < m - 1; k++) {
      const i  = a + k
      const dt = t[i + 1] - t[i]
      const gx = (lon[i + 1] - lon[i]) * cosLat0 * R_EARTH
      const gy = (lat[i + 1] - lat[i])           * R_EARTH
      const wxMid = 0.5 * (wxi[k] + wxi[k + 1])
      const wyMid = 0.5 * (wyi[k] + wyi[k + 1])
      stepX[k] = gx - wxMid * dt
      stepY[k] = gy - wyMid * dt
    }
  }
}
