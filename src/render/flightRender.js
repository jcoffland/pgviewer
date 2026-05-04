// Build Cesium scene objects for a Flight, using Primitive collections for
// dense geometry (track, shadow line) and Entities for sparse decoration
// (marks, labels, task).
//
// Returns a FlightLayer with `attach(viewer)` / `detach(viewer)` /
// `setVisible(group, bool)` helpers; the viewer owns one per flight and
// rebuilds the track sub-layer when the coloring choice changes.

import * as Cesium from 'cesium'
import {
  Bounds, Scale, ZeroCenteredScale,
  defaultGradient, bilinearGradient,
  salient2, datetimeFloor, circleCoords,
} from '../igc/index.js'
import {TURNPOINT_ICON, START_ICON, END_ICON} from '../igc/routeIcons.js'


const TRACK_WIDTH       = 2
const ANALYSIS_WIDTH    = 3
const TASK_WIDTH        = 1
const ROUTE_WIDTH       = 3
const N_BUCKETS         = 32

const SHADOW_FILL       = Cesium.Color.fromCssColorString('#000000').withAlpha(0.3)
const TIME_MARK_COLOR   = Cesium.Color.fromCssColorString('#33ffff')
const THERMAL_COLOR     = Cesium.Color.fromCssColorString('#ff3333')
const GLIDE_COLOR       = Cesium.Color.fromCssColorString('#33ff33')
const DIVE_COLOR        = Cesium.Color.fromCssColorString('#3333ff')
const TASK_COLOR        = Cesium.Color.fromCssColorString('#ff33ff')


const rgbaToCesium = ([r, g, b, a]) => new Cesium.Color(r, g, b, a)
const hexToCesium  = hex            => Cesium.Color.fromCssColorString(hex)


// Build a flat [lon, lat, ele, ...] degrees array from a track over the
// half-open index range [a, b). Defaults to the whole track. Output goes
// through Cesium.fromDegreesArrayHeights.
const cartesians = (track, a = 0, b = track.lat.length) => {
  const out = new Array((b - a) * 3)
  let k = 0
  for (let i = a; i < b; i++) {
    out[k++] = track.lon[i] * 180 / Math.PI
    out[k++] = track.lat[i] * 180 / Math.PI
    out[k++] = track.ele[i]
  }
  return Cesium.Cartesian3.fromDegreesArrayHeights(out)
}


// ---------- bounds + scales -------------------------------------------

export const aggregateBounds = flights => {
  const out = {ele: null, climb: null, tec: null, speed: null, t: null}
  for (const f of flights)
    for (const k of Object.keys(out)) {
      const b = f.track.bounds[k]
      if (!b) continue
      if (!out[k]) out[k] = new Bounds(b.tuple())
      else out[k].update(b)
    }
  return out
}


export const buildScale = (key, bounds) => {
  switch (key) {
    case 'climb':
      if (!bounds.climb) return null
      return new ZeroCenteredScale(
        [Math.max(-5, bounds.climb.min), Math.min(5, bounds.climb.max)],
        'climb', bilinearGradient)
    case 'tec':
      if (!bounds.tec) return null
      return new ZeroCenteredScale(
        bounds.tec.tuple(), 'tec', bilinearGradient)
    case 'altitude':
      if (!bounds.ele) return null
      return new Scale(bounds.ele.tuple(), 'altitude', defaultGradient)
    case 'speed':
      if (!bounds.speed) return null
      return new Scale(bounds.speed.tuple(), 'speed', defaultGradient)
    case 'time':
      if (!bounds.t) return null
      return new Scale(bounds.t.tuple(), 'time', defaultGradient)
    default: return null
  }
}


// Per-segment value used to drive the gradient.
const segmentValue = (track, key, i) => {
  switch (key) {
    case 'climb':    return track.climb[i]
    case 'tec':      return track.tec[i]
    case 'speed':    return track.speed[i]
    case 'altitude': return (track.ele[i] + track.ele[i + 1]) / 2
    case 'time':     return (track.t[i] + track.t[i + 1]) / 2
    default:         return null
  }
}


// ---------- track polyline collection ---------------------------------

// One polyline per maximal run of consecutive segments sharing a color
// bucket. Returns a PolylineCollection ready to add to scene.primitives.
const buildTrackCollection = (flight, key, scale) => {
  const coll  = new Cesium.PolylineCollection()
  const track = flight.track
  const n     = track.lat.length
  if (n < 2) return coll

  if (key == 'solid_color' || !scale) {
    coll.add({
      positions: cartesians(track),
      width:     TRACK_WIDTH,
      material:  Cesium.Material.fromType('Color',
        {color: hexToCesium(flight.color)}),
    })
    return coll
  }

  // Discretize each segment to a color bucket, then group consecutive runs
  // sharing the same bucket into a single polyline.
  const buckets = new Array(n - 1)
  for (let i = 0; i < buckets.length; i++)
    buckets[i] = scale.discretize(segmentValue(track, key, i), N_BUCKETS)

  // Pre-compute the 32 colors so we don't recompute per run.
  const colors = []
  for (let i = 0; i < N_BUCKETS; i++)
    colors.push(rgbaToCesium(scale.gradient(i / (N_BUCKETS - 1))))

  let runStart = 0
  for (let i = 1; i <= buckets.length; i++) {
    if (i == buckets.length || buckets[i] != buckets[runStart]) {
      // run [runStart, i) covers indices [runStart, i] inclusive
      coll.add({
        positions: cartesians(track, runStart, i + 1),
        width:     TRACK_WIDTH,
        material:  Cesium.Material.fromType('Color',
          {color: colors[buckets[runStart]]}),
      })
      runStart = i
    }
  }
  return coll
}


// ---------- entity-based decoration -----------------------------------

const altitudeEntity = (lonDeg, latDeg, ele, color) => new Cesium.Entity({
  position: Cesium.Cartesian3.fromDegrees(lonDeg, latDeg, ele),
  point: {
    pixelSize:    6,
    color,
    outlineColor: Cesium.Color.BLACK,
    outlineWidth: 1,
  },
  label: {
    text:            ele.toFixed(0) + 'm',
    font:            '11px sans-serif',
    fillColor:       Cesium.Color.WHITE,
    outlineColor:    Cesium.Color.BLACK,
    outlineWidth:    2,
    style:           Cesium.LabelStyle.FILL_AND_OUTLINE,
    pixelOffset:     new Cesium.Cartesian2(8, 0),
    showBackground:  true,
    backgroundColor: Cesium.Color.BLACK.withAlpha(0.5),
  },
})


const buildAltitudeMarks = (flight, scale) => {
  const track = flight.track
  if (!track.elevationData) return []
  const picks = salient2(track.ele, [100, 50, 10])
  const out   = []
  for (const [i] of picks) {
    const ele   = track.ele[i]
    const color = scale ? rgbaToCesium(scale.color(ele)) : Cesium.Color.WHITE
    out.push(altitudeEntity(track.lonDeg(i), track.latDeg(i), ele, color))
  }
  return out
}


const formatHHMM = dt => {
  const h = String(dt.getUTCHours()).padStart(2, '0')
  const m = String(dt.getUTCMinutes()).padStart(2, '0')
  return h + ':' + m
}


const timeEntity = (coord, dt) => new Cesium.Entity({
  position: Cesium.Cartesian3.fromDegrees(coord.lonDeg, coord.latDeg, coord.ele),
  point: {
    pixelSize:    6,
    color:        TIME_MARK_COLOR,
    outlineColor: Cesium.Color.BLACK,
    outlineWidth: 1,
  },
  label: {
    text:            formatHHMM(dt),
    font:            '11px sans-serif',
    fillColor:       Cesium.Color.WHITE,
    outlineColor:    Cesium.Color.BLACK,
    outlineWidth:    2,
    style:           Cesium.LabelStyle.FILL_AND_OUTLINE,
    pixelOffset:     new Cesium.Cartesian2(8, 0),
    showBackground:  true,
    backgroundColor: Cesium.Color.BLACK.withAlpha(0.5),
  },
})


const buildTimeMarks = flight => {
  const track = flight.track
  const n     = track.lat.length
  if (n < 2) return []
  const out  = []
  const step = 300

  const dtFirst = new Date(track.t[0] * 1000)
  const dtLast  = new Date(track.t[n - 1] * 1000)
  out.push(timeEntity(track.coord(0), dtFirst))
  let dt = datetimeFloor(dtFirst, step)
  while (dt <= dtFirst) dt = new Date(dt.getTime() + step * 1000)
  while (dt < dtLast) {
    out.push(timeEntity(track.coordAt(dt), dt))
    dt = new Date(dt.getTime() + step * 1000)
  }
  out.push(timeEntity(track.coord(n - 1), dtLast))
  return out
}


const buildAnalysis = (flight, slices, color, kind) => {
  if (!flight.track.elevationData || !slices.length) return []
  const t   = flight.track
  const out = []

  for (const [a, b] of slices) {
    const c0  = t.coord(a)
    const c1  = t.coord(b)
    const mid = c0.halfwayTo(c1)

    out.push(new Cesium.Entity({
      polyline: {
        positions: Cesium.Cartesian3.fromDegreesArrayHeights([
          c0.lonDeg, c0.latDeg, c0.ele,
          c1.lonDeg, c1.latDeg, c1.ele,
        ]),
        width:    ANALYSIS_WIDTH,
        material: color,
      },
    }))

    const dt = t.t[b] - t.t[a]
    const dz = c1.ele - c0.ele
    const dp = c0.distanceTo(c1)
    let label
    if (kind == 'thermal')
      label = dz.toFixed(0) + 'm at ' + (dz / dt).toFixed(1) + 'm/s'
    else if (kind == 'glide')
      label = (dp / 1000).toFixed(1) + 'km at ' +
              (dz < 0 ? (-dp / dz).toFixed(1) : '\u221e') + ':1, ' +
              (3.6 * dp / dt).toFixed(0) + 'km/h'
    else
      label = (-dz).toFixed(0) + 'm at ' + (dz / dt).toFixed(1) + 'm/s'

    out.push(new Cesium.Entity({
      position: Cesium.Cartesian3.fromDegrees(mid.lonDeg, mid.latDeg, mid.ele),
      point: {
        pixelSize:    6,
        color,
        outlineColor: Cesium.Color.BLACK,
        outlineWidth: 1,
      },
      label: {
        text:            label,
        font:            '11px sans-serif',
        fillColor:       Cesium.Color.WHITE,
        outlineColor:    Cesium.Color.BLACK,
        outlineWidth:    2,
        style:           Cesium.LabelStyle.FILL_AND_OUTLINE,
        pixelOffset:     new Cesium.Cartesian2(8, -14),
        showBackground:  true,
        backgroundColor: Cesium.Color.BLACK.withAlpha(0.6),
      },
    }))
  }
  return out
}


const buildTask = flight => {
  const decl = flight.track.declaration
  if (!decl) return []
  const out = []

  const seen = new Set()
  for (const tp of decl.tps) {
    if (seen.has(tp.name)) continue
    seen.add(tp.name)
    out.push(new Cesium.Entity({
      position: Cesium.Cartesian3.fromDegrees(
        tp.coord.lonDeg, tp.coord.latDeg, 0),
      point: {
        pixelSize:    8,
        color:        TASK_COLOR,
        outlineColor: Cesium.Color.BLACK,
        outlineWidth: 1,
      },
      label: {
        text:            tp.name,
        font:            '11px sans-serif',
        fillColor:       Cesium.Color.WHITE,
        outlineColor:    Cesium.Color.BLACK,
        outlineWidth:    2,
        style:           Cesium.LabelStyle.FILL_AND_OUTLINE,
        pixelOffset:     new Cesium.Cartesian2(10, 0),
        showBackground:  true,
        backgroundColor: Cesium.Color.BLACK.withAlpha(0.6),
      },
    }))
  }

  const seenRadius = new Set()
  for (const tp of decl.tps) {
    if (!tp.radius) continue
    const key = tp.name + '|' + tp.radius
    if (seenRadius.has(key)) continue
    seenRadius.add(key)
    const ring = circleCoords(tp.coord, tp.radius)
    out.push(new Cesium.Entity({
      polyline: {
        positions:     Cesium.Cartesian3.fromDegreesArray(
          ring.flatMap(c => [c.lonDeg, c.latDeg])),
        width:         TASK_WIDTH,
        material:      TASK_COLOR,
        clampToGround: true,
      },
    }))
  }

  let prev = null
  for (const tp of decl.tps) {
    if (!prev) {prev = tp; continue}
    if (prev.name == tp.name) continue
    out.push(new Cesium.Entity({
      polyline: {
        positions: Cesium.Cartesian3.fromDegreesArray([
          prev.coord.lonDeg, prev.coord.latDeg,
          tp.coord.lonDeg,   tp.coord.latDeg,
        ]),
        width:         TASK_WIDTH,
        material:      TASK_COLOR,
        clampToGround: true,
      },
    }))
    prev = tp
  }

  return out
}


// Shadow wall: one entity holding the vertical wall geometry. When the
// flight has terrainHeights sampled, the wall's bottom follows the
// terrain. Without it, Cesium clamps to the ellipsoid surface.
const buildShadowWall = flight => {
  const track = flight.track
  if (track.lat.length < 2) return []
  const wall = {
    positions: cartesians(track),
    material:  SHADOW_FILL,
    outline:   false,
  }
  if (flight.terrainHeights) wall.minimumHeights = flight.terrainHeights
  return [new Cesium.Entity({wall})]
}


// ---------- route layer -----------------------------------------------

// Build the XC-scoring route: white legs (with black outline for
// contrast), turnpoint icons at each leg endpoint, plus start/end
// markers at the flight's actual takeoff and landing positions. Returns
// an empty array when no route data is present (e.g. legacy share with
// no `score.route`, or scoring failed).
const buildRoute = flight => {
  const route = flight.score && flight.score.route
  if (!route || !route.legs || !route.legs.length) return []
  const out = []

  const lineMaterial = new Cesium.PolylineOutlineMaterialProperty({
    color:        Cesium.Color.WHITE,
    outlineColor: Cesium.Color.BLACK,
    outlineWidth: 1,
  })

  for (const leg of route.legs) {
    out.push(new Cesium.Entity({
      polyline: {
        positions: Cesium.Cartesian3.fromDegreesArrayHeights([
          leg.a.lon, leg.a.lat, leg.a.ele,
          leg.b.lon, leg.b.lat, leg.b.ele,
        ]),
        width:    ROUTE_WIDTH,
        material: lineMaterial,
      },
    }))
  }

  // Turnpoint markers (anchored at center on the fix's altitude).
  const tps = route.tps || []
  for (const tp of tps) {
    out.push(new Cesium.Entity({
      position: Cesium.Cartesian3.fromDegrees(tp.lon, tp.lat, tp.ele),
      billboard: {
        image:           TURNPOINT_ICON,
        verticalOrigin:  Cesium.VerticalOrigin.CENTER,
        horizontalOrigin: Cesium.HorizontalOrigin.CENTER,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      },
    }))
  }

  // Start (takeoff) and end (landing) markers — at the FIRST and LAST
  // track fixes, not the route's entry/exit points (which sit on the
  // first/last leg endpoint).
  const t = flight.track
  const n = t.lat.length
  if (2 <= n) {
    const deg = i => [t.lon[i] * 180 / Math.PI, t.lat[i] * 180 / Math.PI, t.ele[i]]
    const [lo0, la0, el0] = deg(0)
    const [loN, laN, elN] = deg(n - 1)
    out.push(new Cesium.Entity({
      position: Cesium.Cartesian3.fromDegrees(lo0, la0, el0),
      billboard: {
        image: START_ICON,
        verticalOrigin:  Cesium.VerticalOrigin.CENTER,
        horizontalOrigin: Cesium.HorizontalOrigin.CENTER,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      },
    }))
    out.push(new Cesium.Entity({
      position: Cesium.Cartesian3.fromDegrees(loN, laN, elN),
      billboard: {
        image: END_ICON,
        verticalOrigin:  Cesium.VerticalOrigin.CENTER,
        horizontalOrigin: Cesium.HorizontalOrigin.CENTER,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      },
    }))
  }

  return out
}


// ---------- FlightLayer ------------------------------------------------

// Holds all scene objects for one flight. The viewer calls attach() once,
// detach() to remove. Decoration entity groups (shadow wall, altitude /
// time marks, thermals/glides/dives, task) are built lazily on first
// visibility request and cached, so a flight that's never selected costs
// only its track polylines.
const ENTITY_BUILDERS = {
  shadowWall:    (f, scales) => buildShadowWall(f),
  altitudeMarks: (f, scales) => buildAltitudeMarks(f, scales.altitude),
  timeMarks:     (f, scales) => buildTimeMarks(f),
  thermals:      (f, scales) => buildAnalysis(f, f.track.thermals, THERMAL_COLOR, 'thermal'),
  glides:        (f, scales) => buildAnalysis(f, f.track.glides,   GLIDE_COLOR,   'glide'),
  dives:         (f, scales) => buildAnalysis(f, f.track.dives,    DIVE_COLOR,    'dive'),
  task:          (f, scales) => buildTask(f),
  route:         (f, scales) => buildRoute(f),
}


export class FlightLayer {
  constructor(flight, scales, coloringKey) {
    this.flight = flight
    this.scales = scales
    this.coloringKey = coloringKey
    this.viewer = null

    this.trackColl = coloringKey == 'hidden'
      ? new Cesium.PolylineCollection()
      : buildTrackCollection(flight, coloringKey, scales[coloringKey])

    // null entries are built on first visibility request.
    this.entityGroups = {
      shadowWall: null, altitudeMarks: null, timeMarks: null,
      thermals: null, glides: null, dives: null, task: null, route: null,
    }
  }


  attach(viewer) {
    if (this.viewer) return
    this.viewer = viewer
    viewer.scene.primitives.add(this.trackColl)
    for (const ents of Object.values(this.entityGroups))
      if (ents) for (const e of ents) viewer.entities.add(e)
  }


  detach(viewer) {
    if (!this.viewer) return
    viewer.scene.primitives.remove(this.trackColl)
    for (const ents of Object.values(this.entityGroups))
      if (ents) for (const e of ents) viewer.entities.remove(e)
    this.viewer = null
  }


  // Rebuild only the track collection in place. Cheap because it's
  // a single primitive replacement, not thousands of entity ops.
  rebuildTrack(viewer, coloringKey) {
    this.coloringKey = coloringKey
    if (this.viewer) viewer.scene.primitives.remove(this.trackColl)
    this.trackColl = coloringKey == 'hidden'
      ? new Cesium.PolylineCollection()
      : buildTrackCollection(this.flight, coloringKey, this.scales[coloringKey])
    if (this.viewer) viewer.scene.primitives.add(this.trackColl)
  }


  // Rebuild the shadow wall after terrain heights arrive. No-op if
  // shadowWall hasn't been built yet (next ensure will pick up terrain).
  rebuildShadowWall(viewer) {
    const old = this.entityGroups.shadowWall
    if (!old) return
    const wasShown = old.length ? old[0].show : false
    if (this.viewer) for (const e of old) viewer.entities.remove(e)
    const ents = buildShadowWall(this.flight)
    for (const e of ents) e.show = wasShown
    this.entityGroups.shadowWall = ents
    if (this.viewer) for (const e of ents) viewer.entities.add(e)
  }


  // Build a group lazily and add to viewer if attached.
  _ensure(group) {
    if (this.entityGroups[group]) return this.entityGroups[group]
    const ents = ENTITY_BUILDERS[group](this.flight, this.scales)
    this.entityGroups[group] = ents
    if (this.viewer) for (const e of ents) this.viewer.entities.add(e)
    return ents
  }


  // Free a built decoration group: remove its entities from the viewer
  // and clear the cache slot so the next show rebuilds.
  _release(group) {
    const ents = this.entityGroups[group]
    if (!ents) return
    if (this.viewer) for (const e of ents) this.viewer.entities.remove(e)
    this.entityGroups[group] = null
  }


  setTrackVisible(v) {
    this.trackColl.show = v
  }


  setShadowVisible(v) {
    if (!v) return this._release('shadowWall')
    for (const e of this._ensure('shadowWall')) e.show = true
  }


  setEntityGroupVisible(group, v) {
    if (!v) return this._release(group)
    for (const e of this._ensure(group)) e.show = true
  }


  // BoundingSphere covering all coords. Used by camera.flyTo.
  boundingSphere() {
    return Cesium.BoundingSphere.fromPoints(cartesians(this.flight.track))
  }
}
