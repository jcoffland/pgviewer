// Abstract base for per-fix wind estimation. Each concrete model is a
// subclass that overrides `fitForCircle(...)` to return a per-circle
// {wx, wy, quality, tCenter, alt} record from a window of ground-
// velocity samples. The base handles the rest of the pipeline:
//
//   1. Compute per-fix ground velocity (gx, gy) and heading (trackHd).
//   2. For each detected thermal segment, walk fixes accumulating
//      heading change; once one full circle is covered, gate quality
//      (turn-rate uniformity, time-step regularity), then call the
//      subclass's `fitForCircle(...)` to extract a wind estimate from
//      that circle.
//   3. Hampel-filter the per-circle measurements to drop outliers
//      (vector distance > k · MAD over local neighbors).
//   4. Feed survivors into a WindStore which answers (time, alt)
//      queries with a quality + time + altitude-weighted average.
//
// Per-fix wind = store's answer at (t[i], ele[i]). Fixes without any
// nearby measurement (>5 min, >1km altitude diff) get NaN.
// Per-fix airspeed = |ground_velocity - wind|.

import {WindStore} from './windStore.js'

const R_EARTH        = 6371000
const FULL_CIRCLE    = 2 * Math.PI

const MIN_CIRCLE_FIXES = 9
const MAX_DT_AVG       = 2.0
const MAX_DT_STEP      = 3.0

const HAMPEL_HALF    = 4
const HAMPEL_K       = 3
const HAMPEL_MIN     = 4
const HAMPEL_MAD_MIN = 0.1


export class WindModel {
  // Short identifier used in track.windModels[].name. Subclasses set this.
  static modelName  = 'unknown'

  // false for production models (`cosfit`); true for models kept
  // around only for cross-validation / diagnostic comparison (`vfit`,
  // `mean`, `resampled`).
  static diagnostic = false

  // Per-subclass turn-rate uniformity threshold (maxDev/|meanRate|).
  // Larger value accepts more variable turn rates. Cosfit and mean
  // tolerate paraglider bank modulation (2.0); vfit and resampled
  // demand tighter circles (1.0) because their fits are more
  // sensitive to non-uniform sampling.
  static qualityMaxRatio = 2.0

  // Subclass implements: return {tCenter, alt, wx, wy, quality, i0, n}
  // or null if the per-circle fit fails. Inputs:
  //   i0, n            — circle samples are fixes [i0, i0+n).
  //   t, ele           — full-track time / elevation arrays.
  //   gx, gy           — per-fix ground velocity (east, north) m/s.
  //   trackHd          — per-fix heading, 0 = north going clockwise.
  //   meanRate         — mean angular rate (rad/s) over the circle.
  //   qMetric          — turn-rate uniformity (maxDev/|meanRate|),
  //                      already gated < qualityMaxRatio.
  fitForCircle(_i0, _n, _t, _ele, _gx, _gy, _trackHd, _meanRate, _qMetric) {
    throw new Error(`${this.constructor.name}.fitForCircle() not implemented`)
  }

  // Detect circles inside thermal segment [a, b] and emit one fit per
  // accepted circle. Calls the subclass's `fitForCircle` for each.
  fitCirclesInSegment(a, b, t, ele, gx, gy, trackHd) {
    const out = []
    const m   = b - a + 1
    if (m < MIN_CIRCLE_FIXES) return out

    const angRate = new Float64Array(m)
    for (let k = 1; k < m; k++) {
      const dt = t[a + k] - t[a + k - 1]
      if (dt <= 0) {angRate[k] = 0; continue}
      angRate[k] = wrapPi(trackHd[a + k] - trackHd[a + k - 1]) / dt
    }

    const qMax  = this.constructor.qualityMaxRatio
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
      if (qMax <= qMetric) {head += 1; continue}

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

      const fit = this.fitForCircle(
        a + head, nUsed, t, ele, gx, gy, trackHd, meanRate, qMetric)
      if (!fit) {head += 1; continue}

      out.push(fit)
      suspend = (nUsed >> 2) || 1
      head    = head + 1
    }

    return out
  }

  // Run the full pipeline: detect circles, fit each, Hampel-filter the
  // measurements, push survivors into a WindStore, then evaluate per
  // fix. Writes the four canonical fields onto `track`.
  estimate(track) {
    const n = track.lat.length
    const fields = WindModel.emptyFields(n)
    if (n < 2 || !track.thermals?.length) {
      WindModel.writeFields(track, fields)
      return fields
    }

    const lat0    = track.lat[n >> 1]
    const cosLat0 = Math.cos(lat0)

    const gx      = new Float64Array(n)
    const gy      = new Float64Array(n)
    const trackHd = new Float64Array(n)
    computeGroundVelocity(track, cosLat0, gx, gy, trackHd)

    const fits = []
    for (const [a, b] of track.thermals)
      for (const f of this.fitCirclesInSegment(
        a, b, track.t, track.ele, gx, gy, trackHd))
        fits.push(f)

    const survivors = hampelFilter(fits)
    const store = new WindStore()
    for (const f of survivors)
      store.add(f.tCenter, f.alt, f.wx, f.wy, f.quality)

    for (let i = 0; i < n; i++) {
      const r = store.getWind(track.t[i], track.ele[i])
      if (!r.found) continue
      fields.windX[i]    = r.wx
      fields.windY[i]    = r.wy
      fields.windVar[i]  = 0
      fields.airSpeed[i] = Math.hypot(gx[i] - r.wx, gy[i] - r.wy)
    }
    WindModel.writeFields(track, fields)
    return fields
  }

  // Convenience: allocate the four wind field arrays, all NaN.
  static emptyFields(n) {
    return {
      windX:    new Float32Array(n).fill(NaN),
      windY:    new Float32Array(n).fill(NaN),
      windVar:  new Float32Array(n).fill(NaN),
      airSpeed: new Float32Array(n).fill(NaN),
    }
  }

  // Convenience: store the four fields onto `track`.
  static writeFields(track, f) {
    track.windX    = f.windX
    track.windY    = f.windY
    track.windVar  = f.windVar
    track.airSpeed = f.airSpeed
  }
}


// Per-fix ground velocity (east, north) in m/s and heading (rad,
// 0 = north, going clockwise). Centred difference, edges replicated.
const computeGroundVelocity = (track, cosLat0, gx, gy, trackHd) => {
  const lat = track.lat, lon = track.lon, t = track.t
  const n = lat.length
  for (let i = 0; i < n; i++) {
    const iPrev = 0 < i     ? i - 1 : i
    const iNext = i < n - 1 ? i + 1 : i
    const dt = t[iNext] - t[iPrev]
    if (dt <= 0) {gx[i] = 0; gy[i] = 0; trackHd[i] = 0; continue}
    const dx = (lon[iNext] - lon[iPrev]) * cosLat0 * R_EARTH / dt
    const dy = (lat[iNext] - lat[iPrev]) * R_EARTH / dt
    gx[i] = dx
    gy[i] = dy
    trackHd[i] = Math.atan2(dx, dy)            // 0 = north, π/2 = east
  }
}


// Drop measurements whose 2D distance from the local median exceeds
// HAMPEL_K · MAD. Window = HAMPEL_HALF neighbors each side, clipped
// at array boundaries. MAD is floored at HAMPEL_MAD_MIN to avoid
// rejecting legitimate small variations when neighbors happen to
// agree closely. Returns a new array of survivors.
const hampelFilter = fits => {
  const n = fits.length
  if (n < HAMPEL_MIN) return fits.slice()
  const out = []
  const dxBuf = new Float64Array(2 * HAMPEL_HALF)
  const dyBuf = new Float64Array(2 * HAMPEL_HALF)
  const distBuf = new Float64Array(2 * HAMPEL_HALF)
  for (let i = 0; i < n; i++) {
    const lo = Math.max(0, i - HAMPEL_HALF)
    const hi = Math.min(n - 1, i + HAMPEL_HALF)
    let m = 0
    for (let j = lo; j <= hi; j++) {
      if (j == i) continue
      dxBuf[m] = fits[j].wx
      dyBuf[m] = fits[j].wy
      m++
    }
    if (m < HAMPEL_MIN) {out.push(fits[i]); continue}
    const medX = median(dxBuf, m)
    const medY = median(dyBuf, m)
    for (let k = 0; k < m; k++)
      distBuf[k] = Math.hypot(dxBuf[k] - medX, dyBuf[k] - medY)
    const mad = Math.max(HAMPEL_MAD_MIN, median(distBuf, m))
    const dev = Math.hypot(fits[i].wx - medX, fits[i].wy - medY)
    if (dev <= HAMPEL_K * mad) out.push(fits[i])
  }
  return out
}


// Median of the first `len` values of a (the buffer may have stale
// values past len). Sorts in place. Linear-time selection would be
// faster but len is small (≤8).
const median = (a, len) => {
  const copy = a.slice(0, len)
  copy.sort((p, q) => p - q)
  const mid = len >> 1
  return len % 2 ? copy[mid] : 0.5 * (copy[mid - 1] + copy[mid])
}


const wrapPi = a => {
  while (a >  Math.PI) a -= FULL_CIRCLE
  while (a <= -Math.PI) a += FULL_CIRCLE
  return a
}
