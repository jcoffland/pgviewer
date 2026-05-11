// Thermal-traces layer. One tracer per qualifying fix inside any
// track.thermals[] segment: a curved line through (origin lat/lon/alt,
// t_origin), projected forward and backward by per-altitude-band wind
// (horizontally) and the fix's own netto climb rate W (vertically).
//
// The cumulative horizontal drift at each step is CPU-baked from the
// segment's altitude-sorted per-fix winds (same approach as parband's
// band-wind interpolation), so a tracer that crosses a wind-shear layer
// curves accordingly.
//
// Built lazily on first show (geometry is much heavier than the track).
// Trail-mode shares uniforms with TrackLayer's ribbon: tracers whose
// origin time is outside [currentTime − windowS, currentTime] are
// discarded as the scrubber moves.

import {Cartesian3, Matrix4, Transforms} from 'cesium'
import {buildRibbon} from '../lineData.js'
import {ribbonPrimitive} from '../lineRenderer.js'
import {N_BUCKETS} from '../colorScales.js'
import {
  applyTrailOpts, setTrailTime, updateTrailOpts,
} from '../trailUniforms.js'


const TRACES_HALF_WIDTH_PX   = 1
const TRACES_STEP_ALT_M      = 25      // matches BAND_HEIGHT
const TRACES_N_STEPS         = 24      // ±12 steps → ±300 m vertical envelope
const TRACES_TIME_HORIZON_S  = 120
const TRACES_NETTO_THRESHOLD = 0.25
const TRACES_SINK_CONST      = 1.5


// Build an altitude→wind lookup for one thermal segment. Collects every
// per-fix (alt, windX, windY) inside [a, b], sorts by altitude, and
// returns a function that linearly interpolates between samples
// (clamped at the boundaries). Matches parband's band-wind interpolation
// so the visualised trace shape agrees with what the core estimator uses.
const buildSegmentBandWind = (track, a, b) => {
  const altWind = []
  for (let i = a; i <= b; i++) {
    const z = track.ele[i], wx = track.windX[i], wy = track.windY[i]
    if (!Number.isFinite(z) || !Number.isFinite(wx) || !Number.isFinite(wy)) continue
    altWind.push({z, wx, wy})
  }
  if (!altWind.length) return null
  altWind.sort((p, q) => p.z - q.z)
  const n = altWind.length
  return z => {
    if (z <= altWind[0].z)     return [altWind[0].wx,     altWind[0].wy]
    if (z >= altWind[n - 1].z) return [altWind[n - 1].wx, altWind[n - 1].wy]
    let lo = 0, hi = n - 1
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1
      if (altWind[mid].z <= z) lo = mid; else hi = mid
    }
    const f = (z - altWind[lo].z) / (altWind[hi].z - altWind[lo].z)
    return [altWind[lo].wx * (1 - f) + altWind[hi].wx * f,
            altWind[lo].wy * (1 - f) + altWind[hi].wy * f]
  }
}


// Bake one tracer into a polyline. Returns
//   {positions: Float64(3·P), colors: Float32(4·P),
//    times: Float32(P), dts: Float32(P), tOrigin}
// where P = 2N+1 and each step's world Cartesian is origin + ENU basis ×
// (drift_east, drift_north, dAlt). dts holds the signed time-from-origin
// for the confidence fade in the fragment shader.
const buildTracerPolyline = (
  windAt, lat, lon, ele, t, W, color, N, STEP, mat,
) => {
  const cart = Cartesian3.fromDegrees(
    lon * 180 / Math.PI, lat * 180 / Math.PI, ele)
  Transforms.eastNorthUpToFixedFrame(cart, undefined, mat)
  // Cesium Matrix4 is column-major: east = col 0, north = col 1, up = col 2.
  const eX = mat[0], eY = mat[1], eZ = mat[2]
  const nX = mat[4], nY = mat[5], nZ = mat[6]
  const uX = mat[8], uY = mat[9], uZ = mat[10]

  const P = 2 * N + 1
  const positions = new Float64Array(P * 3)
  const colors    = new Float32Array(P * 4)
  const times     = new Float32Array(P)
  const dts       = new Float32Array(P)

  // Pre-compute cumulative drift (midpoint integration of wind(z)/W).
  // driftE[k] / driftN[k] correspond to signed step (k − N).
  const driftE = new Float64Array(P)
  const driftN = new Float64Array(P)
  let cumE = 0, cumN = 0
  for (let s = 1; s <= N; s++) {
    const [wx, wy] = windAt(ele + (s - 0.5) * STEP)
    cumE += wx * (STEP / W); cumN += wy * (STEP / W)
    driftE[N + s] = cumE; driftN[N + s] = cumN
  }
  cumE = 0; cumN = 0
  for (let s = 1; s <= N; s++) {
    const [wx, wy] = windAt(ele - (s - 0.5) * STEP)
    cumE -= wx * (STEP / W); cumN -= wy * (STEP / W)
    driftE[N - s] = cumE; driftN[N - s] = cumN
  }

  for (let k = 0; k < P; k++) {
    const s    = k - N
    const dAlt = s * STEP
    const dE   = driftE[k], dN = driftN[k]
    positions[k * 3    ] = cart.x + eX * dE + nX * dN + uX * dAlt
    positions[k * 3 + 1] = cart.y + eY * dE + nY * dN + uY * dAlt
    positions[k * 3 + 2] = cart.z + eZ * dE + nZ * dN + uZ * dAlt
    colors   [k * 4    ] = color[0]
    colors   [k * 4 + 1] = color[1]
    colors   [k * 4 + 2] = color[2]
    colors   [k * 4 + 3] = color[3]
    times    [k] = t
    dts      [k] = dAlt / W
  }
  return {positions, colors, times, dts, tOrigin: t}
}


// Returns a Primitive or null when the flight has no qualifying tracers.
const buildTracesPrimitive = (flight, scale) => {
  const track = flight.track
  if (!track.thermals || !track.thermals.length) return null
  if (!track.windX) return null

  const off = track.geoidOffset || 0
  const t0  = track.t[0]
  const N   = TRACES_N_STEPS
  const STEP = TRACES_STEP_ALT_M
  const mat  = new Matrix4()

  const polylines = []
  for (const seg of track.thermals) {
    const [a, b] = seg
    const windAt = buildSegmentBandWind(track, a, b)
    if (!windAt) continue
    for (let i = a; i <= b; i++) {
      const climb = track.climb[i]
      if (!Number.isFinite(climb)) continue
      const W = climb + TRACES_SINK_CONST
      if (W < TRACES_NETTO_THRESHOLD) continue
      const lat = track.lat[i], lon = track.lon[i], ele = track.ele[i]
      if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(ele))
        continue
      let color = [1, 1, 1, 1]
      if (scale) {
        const di = scale.discretize(climb, N_BUCKETS)
        color    = scale.gradient(di / (N_BUCKETS - 1))
      }
      polylines.push(buildTracerPolyline(
        windAt, lat, lon, ele + off, track.t[i] - t0, W, color, N, STEP, mat))
    }
  }
  if (!polylines.length) return null

  // Sort by origin time so trail-mode/scrub filtering on currentTime
  // clips a prefix of tracers cleanly.
  polylines.sort((p, q) => p.tOrigin - q.tOrigin)

  const ribbonData = buildRibbon(polylines)
  const prim = ribbonPrimitive(
    ribbonData, {halfWidthPx: TRACES_HALF_WIDTH_PX,
                 timeHorizon: TRACES_TIME_HORIZON_S})
  prim._pgvRibbonT0 = t0
  return prim
}


export class TracesLayer {
  constructor(flight, scales, trailOpts = null) {
    this.flight       = flight
    this.scales       = scales
    this.trailOpts    = trailOpts
    this.viewer       = null
    this.prim         = null
    this.enabled      = false
    this.trackVisible = true
    this._attached    = false
  }

  attach(viewer) {
    this.viewer = viewer
    if (this.prim) {
      viewer.scene.primitives.add(this.prim)
      this._attached = true
      this.prim.show = this.enabled && this.trackVisible
    }
  }

  detach() {
    if (this.prim && this._attached) {
      try { this.viewer.scene.primitives.remove(this.prim) } catch {}
      this._attached = false
    }
    this.viewer = null
  }

  // Toggle whether tracers should be shown. Builds the primitive on
  // first enable; subsequent toggles just flip the `.show` flag.
  setEnabled(v) {
    this.enabled = !!v
    if (this.enabled && !this._ensure()) return
    if (this.prim) this.prim.show = this.enabled && this.trackVisible
  }

  // Mirror the track's external visibility — when the track is hidden,
  // hide tracers too.
  setTrackVisible(v) {
    this.trackVisible = v
    if (this.prim) this.prim.show = this.enabled && this.trackVisible
  }

  // Rebuild the tracer primitive (used when the climb scale shifts).
  // No-op when tracers are disabled or never built.
  rebuild() {
    if (!this.prim) return
    if (this.viewer && this._attached) {
      try { this.viewer.scene.primitives.remove(this.prim) } catch {}
      this._attached = false
    }
    this.prim = null
    if (!this.enabled) return
    if (!this._ensure()) return
    if (this.prim) this.prim.show = this.enabled && this.trackVisible
  }

  setTrailTime(tWall) { setTrailTime(this.prim, tWall) }

  setTrailParams(patch) {
    this.trailOpts = updateTrailOpts(this.prim, this.trailOpts, patch)
  }

  _ensure() {
    if (this.prim) return true
    const prim = buildTracesPrimitive(this.flight, this.scales.climb)
    if (!prim) return false
    applyTrailOpts(prim, this.trailOpts)
    this.prim = prim
    if (this.viewer) {
      this.viewer.scene.primitives.add(prim)
      this._attached = true
    }
    return true
  }
}
