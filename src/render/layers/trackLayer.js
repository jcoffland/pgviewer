// Track ribbon layer. One ribbon polyline for the whole track. Each
// fix gets a per-vertex colour (from the active gradient) and time-
// relative-to-first-fix (for trail-mode fade). The ribbon is always
// built up front; coloring-key changes rebuild geometry, trail-mode
// changes only push uniforms.

import {Cartesian3, Color} from 'cesium'
import {buildRibbon} from '../lineData.js'
import {ribbonPrimitive} from '../lineRenderer.js'
import {N_BUCKETS, segmentValue} from '../colorScales.js'
import {
  applyTrailOpts, setTrailTime, updateTrailOpts,
} from '../trailUniforms.js'


const TRACK_HALF_WIDTH_PX = 1.5


// Build a Cesium Primitive holding the track ribbon. Degenerate (n < 2)
// tracks emit an empty ribbon: `buildRibbon` produces zero indices for
// a single-point polyline, so the primitive renders nothing.
const buildTrackPrimitive = (flight, key, scale) => {
  const track = flight.track
  const n     = track.lat.length
  const t0    = n ? track.t[0] : 0
  const off   = track.geoidOffset || 0

  const positions = new Float64Array(n * 3)
  const colors    = new Float32Array(n * 4)
  const times     = new Float32Array(n)

  if (n >= 1) {
    const flat = new Array(n * 3)
    for (let i = 0; i < n; i++) {
      flat[i * 3    ] = track.lon[i] * 180 / Math.PI
      flat[i * 3 + 1] = track.lat[i] * 180 / Math.PI
      flat[i * 3 + 2] = track.ele[i] + off
    }
    const carts = Cartesian3.fromDegreesArrayHeights(flat)
    for (let i = 0; i < n; i++) {
      positions[i * 3    ] = carts[i].x
      positions[i * 3 + 1] = carts[i].y
      positions[i * 3 + 2] = carts[i].z
      times[i] = track.t[i] - t0
    }

    if (key == 'solid_color' || !scale) {
      const c = Color.fromCssColorString(flight.color)
      for (let i = 0; i < n; i++) {
        colors[i * 4    ] = c.red
        colors[i * 4 + 1] = c.green
        colors[i * 4 + 2] = c.blue
        colors[i * 4 + 3] = c.alpha
      }
    } else {
      for (let i = 0; i < n; i++) {
        const segIdx = i < n - 1 ? i : n - 2
        const v   = segmentValue(track, key, segIdx)
        const di  = scale.discretize(v, N_BUCKETS)
        const c   = scale.gradient(di / (N_BUCKETS - 1))
        colors[i * 4    ] = c[0]
        colors[i * 4 + 1] = c[1]
        colors[i * 4 + 2] = c[2]
        colors[i * 4 + 3] = c[3]
      }
    }
  }

  const ribbonData = buildRibbon([{positions, colors, times, dts: null}])
  const prim = ribbonPrimitive(ribbonData, {halfWidthPx: TRACK_HALF_WIDTH_PX})
  prim._pgvRibbonT0 = t0
  return prim
}


export class TrackLayer {
  constructor(flight, scales, coloringKey, trailOpts = null) {
    this.flight      = flight
    this.scales      = scales
    this.coloringKey = coloringKey
    this.trailOpts   = trailOpts
    this.viewer      = null
    this.visible     = true
    this.prim        = this._build()
  }

  attach(viewer) {
    this.viewer = viewer
    viewer.scene.primitives.add(this.prim)
    this.prim.show = this.visible
  }

  detach() {
    if (!this.viewer) return
    this.viewer.scene.primitives.remove(this.prim)
    this.viewer = null
  }

  setVisible(v) {
    this.visible = v
    this.prim.show = v
  }

  // Replace the primitive with one built against `coloringKey` and the
  // optional `trailOpts` patch (undefined to leave trail mode alone).
  rebuild(coloringKey, trailOpts) {
    this.coloringKey = coloringKey
    if (trailOpts !== undefined) this.trailOpts = trailOpts
    if (this.viewer) this.viewer.scene.primitives.remove(this.prim)
    this.prim = this._build()
    if (this.viewer) {
      this.viewer.scene.primitives.add(this.prim)
      this.prim.show = this.visible
    }
  }

  setTrailTime(tWall) { setTrailTime(this.prim, tWall) }

  setTrailParams(patch) {
    this.trailOpts = updateTrailOpts(this.prim, this.trailOpts, patch)
  }

  _build() {
    const prim = buildTrackPrimitive(
      this.flight, this.coloringKey, this.scales[this.coloringKey])
    applyTrailOpts(prim, this.trailOpts)
    return prim
  }
}
