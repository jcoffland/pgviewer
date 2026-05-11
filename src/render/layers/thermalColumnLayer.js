// Thermal-column visualisation: two index-aligned primitive groups
// (cylinders + centerlines), both built from the same per-band-knot
// representation of each thermal segment.
//
//   Cylinders   — true oblique cylinder meshes per BAND_HEIGHT band,
//                 coloured by the band's mean coreStrength through the
//                 climb palette. Custom lit appearance.
//   Centerlines — a world-space-thickness ribbon through the band
//                 centers. Uses the shared ribbon primitive so it
//                 scales naturally with the surrounding cylinder.

import {
  Appearance, BoundingSphere, Cartesian3, ComponentDatatype,
  Geometry, GeometryAttribute, GeometryInstance, Primitive,
  PrimitiveType, Transforms,
} from 'cesium'
import {buildRibbon} from '../lineData.js'
import {ribbonPrimitive} from '../lineRenderer.js'
import {IndexedGroup, primitiveAdapter} from '../sceneGroups.js'


const BAND_HEIGHT       = 25      // metres per band
const CYLINDER_ALPHA    = 0.35
const N_SIDES           = 24
const MIN_KNOT_FIXES    = 0
const SMOOTH_HEIGHT_M   = 30      // ±metres of altitude box-averaged into each knot
// World-space half-width of the centerline ribbon (m). The surrounding
// cylinder is ~200–500 m wide, so a ~10 m tube reads as a fine line at
// close range and stays proportionate when zoomed out.
const CENTER_LINE_HALF_WIDTH_M = 10
// Subtract this from a thermal's estimated air velocity (W) before
// looking it up in the climb-colour scale. The track-side climb scale
// is calibrated on the pilot's GPS climb rate, which lags the air's
// true vertical velocity by roughly one paraglider polar sink.
const THERMAL_COLOR_OFFSET   = 1.5

const R_E = 6371000


// Walk fixes in [a, b], accumulate weighted means at altitude knots
// (k = floor(ele / BAND_HEIGHT)). Each fix contributes to its two
// bracketing knots so band boundaries align without stair-stepping.
// Returns Map(k → {lon, lat, r, W}); empty when no usable fixes.
const buildSegmentKnots = (track, a, b, cosLat0) => {
  const sums = new Map()
  for (let i = a; i <= b; i++) {
    const cx = track.coreX[i], cy = track.coreY[i]
    const r  = track.coreRadius[i], w = track.coreStrength[i]
    const v  = track.coreVar[i],    e = track.ele[i]
    if (!Number.isFinite(cx) || !Number.isFinite(cy)) continue
    if (!Number.isFinite(r)  || !Number.isFinite(w))  continue
    if (!Number.isFinite(v)  || v <= 0)               continue
    const wt = 1 / v
    const ks = Math.floor(e / BAND_HEIGHT)
    for (const k of [ks, ks + 1]) {
      const dh = Math.abs(e - k * BAND_HEIGHT)
      if (BAND_HEIGHT / 2 < dh) continue
      const coreLon = track.lon[i] + cx / (R_E * cosLat0)
      const coreLat = track.lat[i] + cy / R_E
      let knot = sums.get(k)
      if (!knot) {
        knot = {sumLon: 0, sumLat: 0, sumR: 0, sumW: 0, sumWt: 0, n: 0}
        sums.set(k, knot)
      }
      knot.sumLon += wt * coreLon
      knot.sumLat += wt * coreLat
      knot.sumR   += wt * r
      knot.sumW   += wt * w
      knot.sumWt  += wt
      knot.n++
    }
  }
  const out = new Map()
  for (const [k, knot] of sums) {
    if (knot.n < MIN_KNOT_FIXES) continue
    out.set(k, {
      lon: knot.sumLon / knot.sumWt,
      lat: knot.sumLat / knot.sumWt,
      r:   knot.sumR   / knot.sumWt,
      W:   knot.sumW   / knot.sumWt,
    })
  }
  return out
}


// Fill gaps in the knot map by linear interpolation and box-average over
// ±halfWin neighbours. Smooths per-fix jitter while preserving altitude
// trends.
const fillAndSmoothKnots = (knots, halfWin) => {
  const ks = [...knots.keys()].sort((p, q) => p - q)
  if (ks.length < 2) return
  for (let i = 0; i < ks.length - 1; i++) {
    const ka = ks[i], kb = ks[i + 1]
    if (kb == ka + 1) continue
    const aA = knots.get(ka), aB = knots.get(kb)
    for (let k = ka + 1; k < kb; k++) {
      const f = (k - ka) / (kb - ka)
      knots.set(k, {
        lon: aA.lon + f * (aB.lon - aA.lon),
        lat: aA.lat + f * (aB.lat - aA.lat),
        r:   aA.r   + f * (aB.r   - aA.r),
        W:   aA.W   + f * (aB.W   - aA.W),
      })
    }
  }
  if (halfWin <= 0) return
  const ksAll = [...knots.keys()].sort((p, q) => p - q)
  const smoothed = new Map()
  for (let idx = 0; idx < ksAll.length; idx++) {
    const lo = Math.max(0, idx - halfWin)
    const hi = Math.min(ksAll.length - 1, idx + halfWin)
    let sumLon = 0, sumLat = 0, sumR = 0, sumW = 0, n = 0
    for (let j = lo; j <= hi; j++) {
      const kn = knots.get(ksAll[j])
      sumLon += kn.lon; sumLat += kn.lat
      sumR   += kn.r;   sumW   += kn.W
      n++
    }
    smoothed.set(ksAll[idx], {
      lon: sumLon / n, lat: sumLat / n, r: sumR / n, W: sumW / n,
    })
  }
  for (const [k, v] of smoothed) knots.set(k, v)
}


const smoothHalfWin = () => Math.max(0, Math.round(SMOOTH_HEIGHT_M / BAND_HEIGHT))


// Visit each thermal segment with its prepared (knots, sorted-keys).
// Yields {knots, ksAll, s} for non-degenerate segments, null buckets
// otherwise — the caller pushes nulls to keep the index alignment.
const walkSegments = (flight, climbScale) => {
  const t = flight.track
  if (!t.coreX || !t.thermals || !t.thermals.length) return []
  if (!climbScale) return []
  const cosLat0 = Math.cos(t.lat[t.lat.length >> 1])
  const halfWin = smoothHalfWin()
  const out = []
  for (let s = 0; s < t.thermals.length; s++) {
    const [a, b] = t.thermals[s]
    const knots = buildSegmentKnots(t, a, b, cosLat0)
    if (knots.size < 2) {out.push(null); continue}
    fillAndSmoothKnots(knots, halfWin)
    const ksAll = [...knots.keys()].sort((p, q) => p - q)
    if (ksAll.length < 2) {out.push(null); continue}
    out.push({knots, ksAll, s})
  }
  return out
}


// ---- Cylinder geometry + appearance (custom lit shader) ----

const COLUMN_VS = `
in vec3 position3DHigh;
in vec3 position3DLow;
in vec3 normal;
in vec4 color;
in float batchId;

out vec3 v_positionEC;
out vec3 v_normalEC;
out vec4 v_color;

void main() {
  vec4 p = czm_computePosition();
  v_positionEC = (czm_modelViewRelativeToEye * p).xyz;
  v_normalEC   = czm_normal * normal;
  v_color      = color;
  gl_Position  = czm_modelViewProjectionRelativeToEye * p;
}
`

const COLUMN_FS = `
in vec3 v_positionEC;
in vec3 v_normalEC;
in vec4 v_color;

void main() {
  vec3 N = normalize(v_normalEC);
  vec3 V = normalize(-v_positionEC);
  float diffuse = abs(dot(N, V)) * 0.6 + 0.4;
  out_FragColor = vec4(v_color.rgb * diffuse, v_color.a);
}
`

const buildColumnAppearance = () => new Appearance({
  vertexShaderSource:   COLUMN_VS,
  fragmentShaderSource: COLUMN_FS,
  translucent:          true,
  closed:               false,
  renderState:          Appearance.getDefaultRenderState(true, false, undefined),
})


// One Geometry for an entire thermal column: K rings of N_SIDES vertices,
// smooth radial normals shared between bands, per-vertex colour from each
// ring's W via climbScale, triangle-stripped between consecutive rings.
const buildColumnGeometry = (knots, ksAll, climbScale, off) => {
  const K = ksAll.length
  const N = N_SIDES
  if (K < 2) return null

  const numVerts = K * N
  const pos  = new Float64Array(numVerts * 3)
  const norm = new Float32Array(numVerts * 3)
  const col  = new Float32Array(numVerts * 4)
  const idx  = new Uint32Array((K - 1) * N * 6)

  for (let k = 0; k < K; k++) {
    const kn = knots.get(ksAll[k])
    const center = Cartesian3.fromDegrees(
      kn.lon * 180 / Math.PI, kn.lat * 180 / Math.PI,
      ksAll[k] * BAND_HEIGHT + off)
    const m = Transforms.eastNorthUpToFixedFrame(center)
    const ex = m[0], ey = m[1], ez = m[2]
    const nx = m[4], ny = m[5], nz = m[6]
    const r    = kn.r
    const rgba = climbScale.color(kn.W - THERMAL_COLOR_OFFSET)

    for (let i = 0; i < N; i++) {
      const th = 2 * Math.PI * i / N
      const cs = Math.cos(th), sn = Math.sin(th)
      const dx = cs * ex + sn * nx
      const dy = cs * ey + sn * ny
      const dz = cs * ez + sn * nz
      const vi = (k * N + i) * 3
      pos[vi    ] = center.x + r * dx
      pos[vi + 1] = center.y + r * dy
      pos[vi + 2] = center.z + r * dz
      norm[vi    ] = dx
      norm[vi + 1] = dy
      norm[vi + 2] = dz
      const ci = (k * N + i) * 4
      col[ci    ] = rgba[0]
      col[ci + 1] = rgba[1]
      col[ci + 2] = rgba[2]
      col[ci + 3] = CYLINDER_ALPHA
    }
  }

  let ii = 0
  for (let k = 0; k < K - 1; k++) {
    const r0 = k       * N
    const r1 = (k + 1) * N
    for (let i = 0; i < N; i++) {
      const i1 = (i + 1) % N
      const a = r0 + i, b = r0 + i1, c = r1 + i1, d = r1 + i
      idx[ii++] = a; idx[ii++] = b; idx[ii++] = c
      idx[ii++] = a; idx[ii++] = c; idx[ii++] = d
    }
  }

  return new Geometry({
    attributes: {
      position: new GeometryAttribute({
        componentDatatype:      ComponentDatatype.DOUBLE,
        componentsPerAttribute: 3, values: pos,
      }),
      normal: new GeometryAttribute({
        componentDatatype:      ComponentDatatype.FLOAT,
        componentsPerAttribute: 3, values: norm,
      }),
      color: new GeometryAttribute({
        componentDatatype:      ComponentDatatype.FLOAT,
        componentsPerAttribute: 4, values: col,
      }),
    },
    indices:        idx,
    primitiveType:  PrimitiveType.TRIANGLES,
    boundingSphere: BoundingSphere.fromVertices(pos),
  })
}


// Each per-thermal bucket is either null (degenerate) or a 1-element
// [Primitive] array — the shape the primitiveAdapter expects.
const buildCylinderBuckets = (flight, scales) => {
  const climbScale = scales && scales.climb
  const off = flight.track.geoidOffset || 0
  return walkSegments(flight, climbScale).map(seg => {
    if (!seg) return null
    const geom = buildColumnGeometry(seg.knots, seg.ksAll, climbScale, off)
    if (!geom) return null
    return [new Primitive({
      geometryInstances: new GeometryInstance({
        geometry: geom,
        id: {_kind: 'thermal', _idx: seg.s},
      }),
      appearance:       buildColumnAppearance(),
      asynchronous:     false,
      compressVertices: false,
    })]
  })
}


const buildCenterBuckets = (flight, scales) => {
  const climbScale = scales && scales.climb
  const off = flight.track.geoidOffset || 0
  return walkSegments(flight, climbScale).map(seg => {
    if (!seg) return null
    const {ksAll, knots, s} = seg
    const P = ksAll.length

    const flat = new Array(P * 3)
    for (let i = 0; i < P; i++) {
      const kn = knots.get(ksAll[i])
      flat[i * 3    ] = kn.lon * 180 / Math.PI
      flat[i * 3 + 1] = kn.lat * 180 / Math.PI
      flat[i * 3 + 2] = ksAll[i] * BAND_HEIGHT + off
    }
    const carts = Cartesian3.fromDegreesArrayHeights(flat)

    const positions = new Float64Array(P * 3)
    const colors    = new Float32Array(P * 4)
    const times     = new Float32Array(P)
    for (let i = 0; i < P; i++) {
      positions[i * 3    ] = carts[i].x
      positions[i * 3 + 1] = carts[i].y
      positions[i * 3 + 2] = carts[i].z
      const kn   = knots.get(ksAll[i])
      const rgba = climbScale.color(kn.W - THERMAL_COLOR_OFFSET)
      colors[i * 4    ] = rgba[0]
      colors[i * 4 + 1] = rgba[1]
      colors[i * 4 + 2] = rgba[2]
      colors[i * 4 + 3] = 1
    }

    const ribbonData = buildRibbon([{positions, colors, times, dts: null}])
    return [ribbonPrimitive(ribbonData, {
      halfWidthM: CENTER_LINE_HALF_WIDTH_M,
      id:         {_kind: 'thermal', _idx: s, _role: 'center'},
    })]
  })
}


export const makeThermalCylindersLayer = () => new IndexedGroup({
  build:    (flight, scales) => buildCylinderBuckets(flight, scales),
  adapter:  primitiveAdapter,
  kindName: 'thermal',
})


export const makeThermalCentersLayer = () => new IndexedGroup({
  build:    (flight, scales) => buildCenterBuckets(flight, scales),
  adapter:  primitiveAdapter,
  kindName: 'thermal',
})
