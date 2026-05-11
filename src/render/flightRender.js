// Public render façade for a single Flight. Owns the Cesium scene
// objects (track ribbon, thermal traces, decoration entity groups,
// decoration primitive groups) via a small layer composition: one
// layer per concern, all sitting on shared sceneGroups helpers.
//
// FlightLayer is intentionally thin — it dispatches to its composed
// layers and centralises just the cross-layer wiring (e.g. the track's
// visibility gates the traces, the selection state fans out to the
// indexed groups).

import {BoundingSphere, Cartesian3, Color} from 'cesium'

import {aggregateBounds, buildScale} from './colorScales.js'
import {TrackLayer}                  from './layers/trackLayer.js'
import {TracesLayer}                 from './layers/tracesLayer.js'
import {makeThermalMarkersLayer}     from './layers/thermalMarkersLayer.js'
import {
  makeThermalCylindersLayer, makeThermalCentersLayer,
} from './layers/thermalColumnLayer.js'
import {makeAnalysisLayer}           from './layers/analysisLayer.js'
import {makeTaskLayer}               from './layers/taskLayer.js'
import {makeRouteLayer}              from './layers/routeLayer.js'
import {makeShadowLayer}             from './layers/shadowLayer.js'

export {aggregateBounds, buildScale}


const GLIDE_COLOR = Color.fromCssColorString('#33ff33')
const DIVE_COLOR  = Color.fromCssColorString('#3333ff')

// Layers whose visibility is per-kind-tagged (selection + filter).
const INDEXED_GROUPS = [
  'thermals', 'glides', 'dives', 'thermalCylinders', 'thermalCenters',
]


export class FlightLayer {
  constructor(flight, scales, coloringKey, trailOpts = null) {
    this.flight = flight
    this.scales = scales
    this.viewer = null

    // Per-kind selected index. -1 means nothing selected for that kind.
    this.selected = {
      thermal: -1, glide: -1, dive: -1, routeLeg: -1, waypoint: -1,
    }

    // Always-built ribbon for the track gradient. Trail mode is a uniform
    // toggle on the same primitive — never rebuilds geometry.
    this.track = new TrackLayer(flight, scales, coloringKey, trailOpts)

    // Lazy ribbon for thermal traces. Heavier; built on first enable.
    this.traces = new TracesLayer(flight, scales, trailOpts)

    // Decoration groups, addressed by name. The visibility, selection,
    // and metric-filter calls dispatch to whichever layer owns the
    // requested kind/group name.
    this.groups = {
      thermals:         makeThermalMarkersLayer(),
      glides:           makeAnalysisLayer({kind: 'glide', color: GLIDE_COLOR}),
      dives:            makeAnalysisLayer({kind: 'dive',  color: DIVE_COLOR}),
      thermalCylinders: makeThermalCylindersLayer(),
      thermalCenters:   makeThermalCentersLayer(),
      shadowWall:       makeShadowLayer(),
      task:             makeTaskLayer(),
      route:            makeRouteLayer(),
    }
  }


  // ---- viewer lifecycle ----

  attach(viewer) {
    if (this.viewer) return
    this.viewer = viewer
    this.track.attach(viewer)
    this.traces.attach(viewer)
    for (const g of Object.values(this.groups)) g.attach(viewer)
  }

  detach() {
    if (!this.viewer) return
    this.track.detach()
    this.traces.detach()
    for (const g of Object.values(this.groups)) g.detach()
    this.viewer = null
  }


  // ---- track + traces rebuilds ----

  rebuildTrack(viewer, coloringKey, trailOpts) {
    this.track.rebuild(coloringKey, trailOpts)
    if (trailOpts !== undefined) this.traces.trailOpts = trailOpts
  }

  // Rebuild thermal traces in place (used after a climb-scale shift).
  rebuildTraces() { this.traces.rebuild() }

  rebuildShadowWall() { this.groups.shadowWall.rebuild(this.flight) }

  // Re-run the thermal layers in place. Used when the active thermal
  // model changes and the underlying analysis data has been swapped.
  rebuildThermals() {
    this.groups.thermals.rebuild(this.flight)
    this.groups.thermalCylinders.rebuild(this.flight, this.scales)
    this.groups.thermalCenters.rebuild(this.flight, this.scales)
  }


  // ---- trail mode (shared by track + traces) ----

  setTrailTime(tWall) {
    this.track.setTrailTime(tWall)
    this.traces.setTrailTime(tWall)
  }

  setTrailParams(patch) {
    this.track.setTrailParams(patch)
    this.traces.setTrailParams(patch)
  }


  // ---- visibility ----

  setTrackVisible(v) {
    this.track.setVisible(v)
    this.traces.setTrackVisible(v)
  }

  setTracesEnabled(v) { this.traces.setEnabled(v) }

  setShadowVisible(v) { this.groups.shadowWall.setVisible(v, this.flight) }

  setEntityGroupVisible(name, v) { this._setGroupVisible(name, v) }
  setPrimitiveGroupVisible(name, v) { this._setGroupVisible(name, v) }

  _setGroupVisible(name, v) {
    const g = this.groups[name]
    if (!g) return
    g.setVisible(v, this.flight, this.scales)
  }


  // ---- selection ----

  setSelected(sel) {
    if (sel.thermal != this.selected.thermal) {
      this.selected.thermal = sel.thermal
      this.groups.thermals.setSelected(sel.thermal)
    }
    if (sel.glide != this.selected.glide) {
      this.selected.glide = sel.glide
      this.groups.glides.setSelected(sel.glide)
    }
    if (sel.dive != this.selected.dive) {
      this.selected.dive = sel.dive
      this.groups.dives.setSelected(sel.dive)
    }
    this.selected.routeLeg = sel.routeLeg
    this.selected.waypoint = sel.waypoint
  }


  // ---- metric filter ("show only selected") ----

  // filter == null → all visible; otherwise {kind, idx} restricts the
  // five indexed layers (thermal markers/cylinders/centers, glides,
  // dives) to just that one item.
  applyMetricFilter(filter) {
    for (const name of INDEXED_GROUPS)
      this.groups[name].applyFilter(filter)
  }


  // BoundingSphere covering all coords. Used by camera.flyTo.
  boundingSphere() {
    const t = this.flight.track
    const n = t.lat.length
    const off = t.geoidOffset || 0
    const flat = new Array(n * 3)
    for (let i = 0; i < n; i++) {
      flat[i * 3    ] = t.lon[i] * 180 / Math.PI
      flat[i * 3 + 1] = t.lat[i] * 180 / Math.PI
      flat[i * 3 + 2] = t.ele[i] + off
    }
    return BoundingSphere.fromPoints(Cartesian3.fromDegreesArrayHeights(flat))
  }
}
