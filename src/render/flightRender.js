// Build Cesium scene objects for a Flight, using Primitive collections for
// dense geometry (track, shadow line) and Entities for sparse decoration
// (marks, labels, task).
//
// Returns a FlightLayer with `attach(viewer)` / `detach(viewer)` /
// `setVisible(group, bool)` helpers; the viewer owns one per flight and
// rebuilds the track sub-layer when the coloring choice changes.

import {
  Appearance, ArcType, BoundingSphere, Cartesian2, Cartesian3, Color,
  ComponentDatatype, Entity, Geometry, GeometryAttribute, GeometryInstance,
  HeightReference, HorizontalOrigin, LabelStyle, Material, Matrix4,
  PolylineColorAppearance, PolylineCollection, PolylineGeometry, Primitive,
  PrimitiveType, Transforms, VerticalOrigin,
} from 'cesium'
import {
  Bounds, Scale, ZeroCenteredScale,
  defaultGradient, bilinearGradient,
  circleCoords,
} from '../igc/index.js'
import {TURNPOINT_ICON, WAYPOINT_ICON, START_ICON, END_ICON}
  from '../igc/routeIcons.js'


const TRACK_WIDTH       = 2
const ANALYSIS_WIDTH    = 3
const TASK_WIDTH        = 1
const N_BUCKETS         = 32

const SHADOW_FILL       = Color.fromCssColorString('#000000').withAlpha(0.3)
const THERMAL_COLOR     = Color.fromCssColorString('#ff3333')
const GLIDE_COLOR       = Color.fromCssColorString('#33ff33')
const DIVE_COLOR        = Color.fromCssColorString('#3333ff')
const TASK_COLOR        = Color.fromCssColorString('#ff33ff')


const rgbaToCesium = ([r, g, b, a]) => new Color(r, g, b, a)
const hexToCesium  = hex            => Color.fromCssColorString(hex)


// Build a flat [lon, lat, ele, ...] degrees array from a track over the
// half-open index range [a, b). Defaults to the whole track. Output goes
// through fromDegreesArrayHeights. `eleOffset` is added to every fix's
// altitude on the way out — used to convert orthometric IGC altitudes
// into Cesium's ellipsoidal frame via the per-flight geoid offset.
const cartesians = (track, a = 0, b = track.lat.length, eleOffset = 0) => {
  const out = new Array((b - a) * 3)
  let k = 0
  for (let i = a; i < b; i++) {
    out[k++] = track.lon[i] * 180 / Math.PI
    out[k++] = track.lat[i] * 180 / Math.PI
    out[k++] = track.ele[i] + eleOffset
  }
  return Cartesian3.fromDegreesArrayHeights(out)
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
  const coll  = new PolylineCollection()
  const track = flight.track
  const n     = track.lat.length
  if (n < 2) return coll
  const off = track.geoidOffset || 0

  if (key == 'solid_color' || !scale) {
    coll.add({
      positions: cartesians(track, 0, n, off),
      width:     TRACK_WIDTH,
      material:  Material.fromType('Color',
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
        positions: cartesians(track, runStart, i + 1, off),
        width:     TRACK_WIDTH,
        material:  Material.fromType('Color',
          {color: colors[buckets[runStart]]}),
      })
      runStart = i
    }
  }
  return coll
}


// ---------- trail-mode track primitive --------------------------------
//
// A custom LINE_STRIP Primitive used when "Trail mode" is enabled.
// Per-vertex attributes: position, color, time. The fragment shader
// computes alpha from |time - currentTime| against a window with a
// trapezoidal envelope (full opacity in the middle, linear fade at the
// ends). Single uniform update per hover; no per-vertex CPU work.
//
// Time is stored as seconds relative to the track's first fix to keep
// the values within Float32 precision.
//
// WebGL 2 / GLSL ES 3.00 (in/out, out_FragColor — same as the thermal
// cylinder appearance).

// nextDelta: world-space (x, y, z) offset to the next fix; identical to
// (next.position − this.position). Float32 is plenty since segments are
// O(10–100 m) at most. The shader projects both endpoints to clip space,
// computes the screen-space direction, and offsets `side` perpendicular
// to it by half the line width in pixels — yielding triangulated thick
// lines that always render at a constant pixel width regardless of zoom.
const TRAIL_VS = `
in vec3 position3DHigh;
in vec3 position3DLow;
in vec3 nextDelta;
in vec4 color;
in float trailTime;
in float side;
in float batchId;

out vec4 v_color;
out float v_time;
out float v_side;

const float HALF_WIDTH_PX = 1.5;

void main() {
  vec4 p0   = czm_computePosition();
  vec4 p1   = p0 + vec4(nextDelta, 0.0);   // delta in eye-relative world
  vec4 cs0  = czm_modelViewProjectionRelativeToEye * p0;
  vec4 cs1  = czm_modelViewProjectionRelativeToEye * p1;

  vec2 vp   = czm_viewport.zw;             // viewport (width, height) px
  vec2 ndc0 = cs0.xy / cs0.w;
  vec2 ndc1 = cs1.xy / cs1.w;
  vec2 dirPx = (ndc1 - ndc0) * 0.5 * vp;
  float len  = length(dirPx);
  vec2 dirN  = (len > 1e-6) ? (dirPx / len) : vec2(1.0, 0.0);
  vec2 nrmPx = vec2(-dirN.y, dirN.x) * side * HALF_WIDTH_PX;
  vec2 nrmNdc = nrmPx / vp * 2.0;
  v_side = side;

  cs0.xy += nrmNdc * cs0.w;

  v_color = color;
  v_time  = trailTime;
  gl_Position = cs0;
}
`

// trailEnabled: 0 → all fixes full-opacity (renderer doubles as the
// non-trail track view). 1 → tent-window time fade.
// AA: |v_side| interpolates from 0 (line center) to 1 (edge); fwidth
// gives the screen-space derivative, so the edge fade is exactly 1 px
// wide regardless of line thickness.
const TRAIL_FS = `
in vec4 v_color;
in float v_time;
in float v_side;

uniform float currentTime;
uniform float windowS;
uniform float fadeFrac;
uniform float trailEnabled;

void main() {
  float alpha = 1.0;
  if (trailEnabled > 0.5) {
    float dt = currentTime - v_time;
    if (dt > windowS || dt < 0.0) discard;
    float fadeStart = windowS * (1.0 - fadeFrac);
    if (dt > fadeStart && fadeFrac > 0.0)
      alpha = (windowS - dt) / max(windowS * fadeFrac, 1e-6);
  }
  float aa = fwidth(v_side);
  alpha *= 1.0 - smoothstep(1.0 - aa, 1.0, abs(v_side));
  out_FragColor = vec4(v_color.rgb, v_color.a * alpha);
}
`


// Build a Primitive whose Material carries the trail uniforms. Cesium's
// Material fabric system normally suffixes uniform names with a per-
// material id (currentTime → currentTime_42) so multiple materials can
// share one shader program. Our custom FS references the bare names, so
// we override the internal `_uniforms` map after construction with
// unsuffixed getter functions. Reads still go through `mat.uniforms.X`
// for the host-side update path, but Cesium's draw-command uniform map
// (which iterates `_uniforms`) will see the raw names.
const buildTrailMaterial = () => {
  const mat = new Material({
    fabric: {
      type: 'PgvTrailMaterial',
      uniforms: {
        currentTime:  0,
        windowS:      60,
        fadeFrac:     0.25,
        trailEnabled: 0,
      },
      source: 'czm_material czm_getMaterial(czm_materialInput m) ' +
              '{ return czm_getDefaultMaterial(m); }',
    },
    translucent: true,
  })
  const u = mat.uniforms
  mat._uniforms = {
    currentTime:  () => u.currentTime,
    windowS:      () => u.windowS,
    fadeFrac:     () => u.fadeFrac,
    trailEnabled: () => u.trailEnabled,
  }
  return mat
}


const buildTrailAppearance = material => new Appearance({
  material,
  vertexShaderSource:   TRAIL_VS,
  fragmentShaderSource: TRAIL_FS,
  translucent:          true,
  closed:               false,
  renderState:          Appearance.getDefaultRenderState(true, false, undefined),
})


// Per fix, emit two vertices (side=-1 left, side=+1 right) carrying the
// position, direction-to-next-fix, color, and time. Triangles connect
// consecutive fix-pairs into ribbons. The vertex shader handles screen-
// space expansion to a fixed pixel width.
const buildTrailGeometry = (flight, key, scale) => {
  const track = flight.track
  const n     = track.lat.length
  if (n < 2) {
    // Degenerate single-fix case: still emit something sane.
    return new Geometry({
      attributes: {position: new GeometryAttribute({
        componentDatatype: ComponentDatatype.DOUBLE,
        componentsPerAttribute: 3, values: new Float64Array(3)})},
      indices:        new Uint32Array(0),
      primitiveType:  PrimitiveType.TRIANGLES,
      boundingSphere: new BoundingSphere(),
    })
  }
  const off = track.geoidOffset || 0
  const t0  = track.t[0]

  // Batch-convert lat/lon/ele to Cartesian world positions (1 call vs N).
  const flat = new Array(n * 3)
  for (let i = 0; i < n; i++) {
    flat[i * 3    ] = track.lon[i] * 180 / Math.PI
    flat[i * 3 + 1] = track.lat[i] * 180 / Math.PI
    flat[i * 3 + 2] = track.ele[i] + off
  }
  const carts = Cartesian3.fromDegreesArrayHeights(flat)

  // Per-fix color in [0, 1] floats.
  const fixCol = new Float32Array(n * 4)
  if (key == 'solid_color' || !scale) {
    const c = Color.fromCssColorString(flight.color)
    for (let i = 0; i < n; i++) {
      fixCol[i * 4    ] = c.red
      fixCol[i * 4 + 1] = c.green
      fixCol[i * 4 + 2] = c.blue
      fixCol[i * 4 + 3] = c.alpha
    }
  } else {
    for (let i = 0; i < n; i++) {
      const segIdx = i < n - 1 ? i : n - 2
      const v   = segmentValue(track, key, segIdx)
      const di  = scale.discretize(v, N_BUCKETS)
      const c   = scale.gradient(di / (N_BUCKETS - 1))
      fixCol[i * 4    ] = c[0]
      fixCol[i * 4 + 1] = c[1]
      fixCol[i * 4 + 2] = c[2]
      fixCol[i * 4 + 3] = c[3]
    }
  }

  // 2 vertices per fix: (left, right). Total 2n vertices.
  const V = 2 * n
  const pos  = new Float64Array(V * 3)
  const nxt  = new Float32Array(V * 3)
  const col  = new Float32Array(V * 4)
  const tim  = new Float32Array(V)
  const sde  = new Float32Array(V)

  for (let i = 0; i < n; i++) {
    const c   = carts[i]
    const j   = i < n - 1 ? i + 1 : i - 1     // last fix borrows prev dir
    const cn  = carts[j]
    const dx  = (i < n - 1 ? +1 : -1) * (cn.x - c.x)
    const dy  = (i < n - 1 ? +1 : -1) * (cn.y - c.y)
    const dz  = (i < n - 1 ? +1 : -1) * (cn.z - c.z)
    const t   = track.t[i] - t0
    for (let k = 0; k < 2; k++) {
      const v = i * 2 + k
      pos[v * 3    ] = c.x; pos[v * 3 + 1] = c.y; pos[v * 3 + 2] = c.z
      nxt[v * 3    ] = dx;  nxt[v * 3 + 1] = dy;  nxt[v * 3 + 2] = dz
      col[v * 4    ] = fixCol[i * 4    ]
      col[v * 4 + 1] = fixCol[i * 4 + 1]
      col[v * 4 + 2] = fixCol[i * 4 + 2]
      col[v * 4 + 3] = fixCol[i * 4 + 3]
      tim[v] = t
      sde[v] = k == 0 ? -1 : 1
    }
  }

  // 2 triangles per consecutive fix pair: (a, b, c) and (b, d, c)
  // where a = left[i], b = right[i], c = left[i+1], d = right[i+1]
  const idx = new Uint32Array(6 * (n - 1))
  let ii = 0
  for (let i = 0; i < n - 1; i++) {
    const a = i * 2,  b = a + 1
    const c = a + 2,  d = c + 1
    idx[ii++] = a; idx[ii++] = b; idx[ii++] = c
    idx[ii++] = b; idx[ii++] = d; idx[ii++] = c
  }

  return new Geometry({
    attributes: {
      position: new GeometryAttribute({
        componentDatatype:      ComponentDatatype.DOUBLE,
        componentsPerAttribute: 3,
        values:                 pos,
      }),
      nextDelta: new GeometryAttribute({
        componentDatatype:      ComponentDatatype.FLOAT,
        componentsPerAttribute: 3,
        values:                 nxt,
      }),
      color: new GeometryAttribute({
        componentDatatype:      ComponentDatatype.FLOAT,
        componentsPerAttribute: 4,
        values:                 col,
      }),
      trailTime: new GeometryAttribute({
        componentDatatype:      ComponentDatatype.FLOAT,
        componentsPerAttribute: 1,
        values:                 tim,
      }),
      side: new GeometryAttribute({
        componentDatatype:      ComponentDatatype.FLOAT,
        componentsPerAttribute: 1,
        values:                 sde,
      }),
    },
    indices:        idx,
    primitiveType:  PrimitiveType.TRIANGLES,
    boundingSphere: BoundingSphere.fromVertices(pos),
  })
}


// Build the Primitive. The returned object exposes its material so the
// caller can update currentTime / windowS / fadeFrac as the user hovers.
const buildTrailPrimitive = (flight, key, scale) => {
  const track = flight.track
  const t0    = track.t[0]
  const geom  = buildTrailGeometry(flight, key, scale)
  const material   = buildTrailMaterial()
  const appearance = buildTrailAppearance(material)
  const prim = new Primitive({
    geometryInstances: new GeometryInstance({geometry: geom}),
    appearance,
    asynchronous: false,
  })
  prim._pgvTrailMaterial = material
  prim._pgvTrailT0       = t0
  return prim
}


// ---------- thermal-traces (Lagrangian parcel projections) ------------
//
// One tracer per qualifying fix inside any track.thermals[] segment: a
// straight line through (origin lat/lon/alt, t_origin), projected forward
// and backward by the local wind (horizontally) and the fix's own netto
// climb rate W (vertically). The line spans 2N+1 altitude steps of
// STEP_ALT meters; alpha fades linearly over a ±TIME_HORIZON time window.
//
// All trajectory geometry is computed in the vertex shader. Per-vertex
// attributes carry the origin position (split into Cesium high/low),
// the local ENU basis, wind, W, color, origin time, and stepIdx; only
// stepIdx and side vary within a tracer's vertices.
//
// Trail-mode reuses the same uniforms as the track ribbon — when on,
// fixes whose origin time is outside [currentTime − windowS, currentTime]
// are discarded, so tracers fade in as the scrubber reaches each origin.

const TRACES_HALF_WIDTH_PX  = 0.75  // thinner than the track (1.5)
const TRACES_STEP_ALT_M     = 25    // matches BAND_HEIGHT
const TRACES_N_STEPS        = 24    // ±12 steps → ±300 m vertical envelope
const TRACES_TIME_HORIZON_S = 120
const TRACES_NETTO_THRESHOLD = 0.25
const TRACES_SINK_CONST      = 1.5

const TRACES_VS = `
in vec3 position3DHigh;
in vec3 position3DLow;
in vec3 east;
in vec3 north;
in vec3 up;
in vec2 wind;
in float W;
in vec4 color;
in float originTime;
in float stepIdx;
in float side;
in float batchId;

out vec4 v_color;
out float v_dt;
out float v_originTime;
out float v_side;

const float HALF_WIDTH_PX = ${TRACES_HALF_WIDTH_PX};
const float STEP_ALT      = ${TRACES_STEP_ALT_M}.0;

void main() {
  // Trajectory offset for this step (signed altitude * basis).
  float dAlt = stepIdx * STEP_ALT;
  float dt   = dAlt / W;
  vec3 offset = east * (wind.x * dt) + north * (wind.y * dt) + up * dAlt;

  // Origin in eye-relative space, then translate.
  vec4 p0 = czm_computePosition() + vec4(offset, 0.0);

  // One step further along the trajectory, for screen-space line widening.
  float dAlt1 = (stepIdx + 1.0) * STEP_ALT;
  float dt1   = dAlt1 / W;
  vec3 offset1 = east * (wind.x * dt1) + north * (wind.y * dt1) + up * dAlt1;
  vec4 p1 = czm_computePosition() + vec4(offset1, 0.0);

  vec4 cs0 = czm_modelViewProjectionRelativeToEye * p0;
  vec4 cs1 = czm_modelViewProjectionRelativeToEye * p1;

  vec2 vp   = czm_viewport.zw;
  vec2 ndc0 = cs0.xy / cs0.w;
  vec2 ndc1 = cs1.xy / cs1.w;
  vec2 dirPx = (ndc1 - ndc0) * 0.5 * vp;
  float len  = length(dirPx);
  vec2 dirN  = (len > 1e-6) ? (dirPx / len) : vec2(1.0, 0.0);
  vec2 nrmPx = vec2(-dirN.y, dirN.x) * side * HALF_WIDTH_PX;
  vec2 nrmNdc = nrmPx / vp * 2.0;

  cs0.xy += nrmNdc * cs0.w;

  v_color      = color;
  v_dt         = dt;
  v_originTime = originTime;
  v_side       = side;
  gl_Position  = cs0;
}
`

const TRACES_FS = `
in vec4 v_color;
in float v_dt;
in float v_originTime;
in float v_side;

uniform float currentTime;
uniform float windowS;
uniform float fadeFrac;
uniform float trailEnabled;

const float TIME_HORIZON = ${TRACES_TIME_HORIZON_S}.0;

void main() {
  // Linear confidence fade with |dt|.
  float confAlpha = max(0.0, 1.0 - abs(v_dt) / TIME_HORIZON);
  if (confAlpha <= 0.0) discard;

  // Trail-mode origin-time fade (matches track ribbon's fragment shader).
  float trailAlpha = 1.0;
  if (trailEnabled > 0.5) {
    float dtOrigin = currentTime - v_originTime;
    if (dtOrigin > windowS || dtOrigin < 0.0) discard;
    float fadeStart = windowS * (1.0 - fadeFrac);
    if (dtOrigin > fadeStart && fadeFrac > 0.0)
      trailAlpha = (windowS - dtOrigin) / max(windowS * fadeFrac, 1e-6);
  }

  float aa = fwidth(v_side);
  float aaAlpha = 1.0 - smoothstep(1.0 - aa, 1.0, abs(v_side));
  out_FragColor = vec4(v_color.rgb,
                       v_color.a * confAlpha * trailAlpha * aaAlpha);
}
`


const buildTracesMaterial = () => {
  const mat = new Material({
    fabric: {
      type: 'PgvTracesMaterial',
      uniforms: {
        currentTime:  0,
        windowS:      60,
        fadeFrac:     0.25,
        trailEnabled: 0,
      },
      source: 'czm_material czm_getMaterial(czm_materialInput m) ' +
              '{ return czm_getDefaultMaterial(m); }',
    },
    translucent: true,
  })
  const u = mat.uniforms
  mat._uniforms = {
    currentTime:  () => u.currentTime,
    windowS:      () => u.windowS,
    fadeFrac:     () => u.fadeFrac,
    trailEnabled: () => u.trailEnabled,
  }
  return mat
}


const buildTracesAppearance = material => new Appearance({
  material,
  vertexShaderSource:   TRACES_VS,
  fragmentShaderSource: TRACES_FS,
  translucent:          true,
  closed:               false,
  renderState:          Appearance.getDefaultRenderState(true, false, undefined),
})


// Build per-tracer Geometry: 2*(2N+1) vertices per tracer, sorted by
// origin time so trail-mode/scrub filtering can clip a prefix. Returns
// null when the flight has no qualifying tracers.
const buildTracesGeometry = (flight, scale) => {
  const track = flight.track
  if (!track.thermals || !track.thermals.length) return null
  if (!track.windX) return null

  const off = track.geoidOffset || 0
  const t0  = track.t[0]

  // Collect tracer origin records first so we can sort by time.
  const origs = []
  for (const seg of track.thermals) {
    const [a, b] = seg
    for (let i = a; i <= b; i++) {
      const climb = track.climb[i]
      const wx    = track.windX[i]
      const wy    = track.windY[i]
      if (!Number.isFinite(climb)) continue
      if (!Number.isFinite(wx) || !Number.isFinite(wy)) continue
      const W = climb + TRACES_SINK_CONST
      if (W < TRACES_NETTO_THRESHOLD) continue
      const lat = track.lat[i], lon = track.lon[i], ele = track.ele[i]
      if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(ele))
        continue
      let r = 1, g = 1, b2 = 1, a2 = 1
      if (scale) {
        const di = scale.discretize(climb, N_BUCKETS)
        const c  = scale.gradient(di / (N_BUCKETS - 1))
        r = c[0]; g = c[1]; b2 = c[2]; a2 = c[3]
      }
      origs.push({lat, lon, ele: ele + off, t: track.t[i] - t0,
                  W, wx, wy, r, g, b: b2, a: a2})
    }
  }
  if (!origs.length) return null
  origs.sort((p, q) => p.t - q.t)

  const T = origs.length
  const N = TRACES_N_STEPS
  const STEPS = 2 * N + 1
  const VPT   = STEPS * 2                 // vertices per tracer (left/right per step)
  const V     = T * VPT

  // Batch lat/lon/ele → Cartesian once.
  const flat = new Array(T * 3)
  for (let i = 0; i < T; i++) {
    flat[i * 3    ] = origs[i].lon * 180 / Math.PI
    flat[i * 3 + 1] = origs[i].lat * 180 / Math.PI
    flat[i * 3 + 2] = origs[i].ele
  }
  const carts = Cartesian3.fromDegreesArrayHeights(flat)

  const pos    = new Float64Array(V * 3)
  const eastA  = new Float32Array(V * 3)
  const northA = new Float32Array(V * 3)
  const upA    = new Float32Array(V * 3)
  const windA  = new Float32Array(V * 2)
  const Warr   = new Float32Array(V)
  const colA   = new Float32Array(V * 4)
  const otim   = new Float32Array(V)
  const sidx   = new Float32Array(V)
  const sde    = new Float32Array(V)

  // Reusable Matrix4 holder for the ENU basis at each origin.
  const mat = new Matrix4()

  for (let i = 0; i < T; i++) {
    const o    = origs[i]
    const cart = carts[i]
    Transforms.eastNorthUpToFixedFrame(cart, undefined, mat)
    // Cesium Matrix4 is column-major: east = col 0, north = col 1, up = col 2.
    const eX = mat[0], eY = mat[1], eZ = mat[2]
    const nX = mat[4], nY = mat[5], nZ = mat[6]
    const uX = mat[8], uY = mat[9], uZ = mat[10]

    const base = i * VPT
    for (let s = -N; s <= N; s++) {
      for (let k = 0; k < 2; k++) {
        const v = base + (s + N) * 2 + k
        pos   [v * 3    ] = cart.x
        pos   [v * 3 + 1] = cart.y
        pos   [v * 3 + 2] = cart.z
        eastA [v * 3    ] = eX
        eastA [v * 3 + 1] = eY
        eastA [v * 3 + 2] = eZ
        northA[v * 3    ] = nX
        northA[v * 3 + 1] = nY
        northA[v * 3 + 2] = nZ
        upA   [v * 3    ] = uX
        upA   [v * 3 + 1] = uY
        upA   [v * 3 + 2] = uZ
        windA [v * 2    ] = o.wx
        windA [v * 2 + 1] = o.wy
        Warr  [v]         = o.W
        colA  [v * 4    ] = o.r
        colA  [v * 4 + 1] = o.g
        colA  [v * 4 + 2] = o.b
        colA  [v * 4 + 3] = o.a
        otim  [v]         = o.t
        sidx  [v]         = s
        sde   [v]         = k == 0 ? -1 : 1
      }
    }
  }

  // Two triangles per consecutive step pair, T tracers.
  const numIdx = T * (2 * N) * 6
  const idx = new Uint32Array(numIdx)
  let ii = 0
  for (let i = 0; i < T; i++) {
    const base = i * VPT
    for (let s = 0; s < 2 * N; s++) {
      const a = base + s * 2,  b = a + 1
      const c = a + 2,         d = c + 1
      idx[ii++] = a; idx[ii++] = b; idx[ii++] = c
      idx[ii++] = b; idx[ii++] = d; idx[ii++] = c
    }
  }

  const geom = new Geometry({
    attributes: {
      position: new GeometryAttribute({
        componentDatatype: ComponentDatatype.DOUBLE,
        componentsPerAttribute: 3, values: pos,
      }),
      east: new GeometryAttribute({
        componentDatatype: ComponentDatatype.FLOAT,
        componentsPerAttribute: 3, values: eastA,
      }),
      north: new GeometryAttribute({
        componentDatatype: ComponentDatatype.FLOAT,
        componentsPerAttribute: 3, values: northA,
      }),
      up: new GeometryAttribute({
        componentDatatype: ComponentDatatype.FLOAT,
        componentsPerAttribute: 3, values: upA,
      }),
      wind: new GeometryAttribute({
        componentDatatype: ComponentDatatype.FLOAT,
        componentsPerAttribute: 2, values: windA,
      }),
      W: new GeometryAttribute({
        componentDatatype: ComponentDatatype.FLOAT,
        componentsPerAttribute: 1, values: Warr,
      }),
      color: new GeometryAttribute({
        componentDatatype: ComponentDatatype.FLOAT,
        componentsPerAttribute: 4, values: colA,
      }),
      originTime: new GeometryAttribute({
        componentDatatype: ComponentDatatype.FLOAT,
        componentsPerAttribute: 1, values: otim,
      }),
      stepIdx: new GeometryAttribute({
        componentDatatype: ComponentDatatype.FLOAT,
        componentsPerAttribute: 1, values: sidx,
      }),
      side: new GeometryAttribute({
        componentDatatype: ComponentDatatype.FLOAT,
        componentsPerAttribute: 1, values: sde,
      }),
    },
    indices:        idx,
    primitiveType:  PrimitiveType.TRIANGLES,
    boundingSphere: BoundingSphere.fromVertices(pos),
  })
  return geom
}


// Returns a Primitive or null if the flight has no qualifying tracers.
const buildTracesPrimitive = (flight, scale) => {
  const geom = buildTracesGeometry(flight, scale)
  if (!geom) return null
  const t0         = flight.track.t[0]
  const material   = buildTracesMaterial()
  const appearance = buildTracesAppearance(material)
  const prim = new Primitive({
    geometryInstances: new GeometryInstance({geometry: geom}),
    appearance,
    asynchronous: false,
  })
  prim._pgvTracesMaterial = material
  prim._pgvTracesT0       = t0
  return prim
}


// ---------- entity-based decoration -----------------------------------

// Build glide / dive segment entities. Per segment: a line + a midpoint
// marker with a stats label. All entities tagged with _kind/_idx.
// The line's selection color is white; default is the base color
// (GLIDE_COLOR or DIVE_COLOR). Returns {flat, byIndex}.
const buildAnalysis = (flight, slices, baseColor, kind) => {
  const out = {flat: [], byIndex: []}
  if (!flight.track.elevationData || !slices.length) return out
  const t   = flight.track
  const off = t.geoidOffset || 0

  for (let s = 0; s < slices.length; s++) {
    const [a, b] = slices[s]
    const c0  = t.coord(a)
    const c1  = t.coord(b)
    const mid = c0.halfwayTo(c1)
    const ents = []

    const line = new Entity({
      polyline: {
        positions: Cartesian3.fromDegreesArrayHeights([
          c0.lonDeg, c0.latDeg, c0.ele + off,
          c1.lonDeg, c1.latDeg, c1.ele + off,
        ]),
        width:    ANALYSIS_WIDTH,
        material: baseColor,
      },
    })
    line._kind = kind
    line._idx  = s
    line._role = 'line'
    ents.push(line)

    const label = (kind == 'glide' ? 'G' : 'D') + (s + 1)

    const marker = new Entity({
      position: Cartesian3.fromDegrees(mid.lonDeg, mid.latDeg, mid.ele + off),
      point: {
        pixelSize:    6,
        color:        baseColor,
        outlineColor: Color.BLACK,
        outlineWidth: 1,
      },
      label: {
        text:            label,
        font:            '11px sans-serif',
        fillColor:       Color.WHITE,
        outlineColor:    Color.BLACK,
        outlineWidth:    2,
        style:           LabelStyle.FILL_AND_OUTLINE,
        pixelOffset:     new Cartesian2(8, -14),
        showBackground:  true,
        backgroundColor: Color.BLACK.withAlpha(0.6),
      },
    })
    marker._kind = kind
    marker._idx  = s
    marker._role = 'marker'
    ents.push(marker)

    out.byIndex.push(ents)
    for (const e of ents) out.flat.push(e)
  }
  return out
}


// Mutate line/marker colors for a glide/dive group: white if selected,
// base color otherwise. Labels unaffected.
const applyAnalysisColors = (byIndex, baseColor, selectedIdx) => {
  for (let s = 0; s < byIndex.length; s++) {
    const isSel = s == selectedIdx
    const lineColor = isSel ? Color.WHITE : baseColor
    for (const e of byIndex[s]) {
      if (e._role == 'line')        e.polyline.material = lineColor
      else if (e._role == 'marker') e.point.color       = lineColor
    }
  }
}


// Thermal-segment lines, colored by selection: white for the user's
// selected thermal in the Thermals panel, black otherwise. Per thermal:
//   - endpoint dots at the segment entry and exit fixes. Mark where
//     the thermal-detection algorithm declared start/end.
//   - center-axis line: thicker polyline through cylinder knot centers,
//     i.e. the column's true axis (skewed if the thermal advected with
//     wind during the climb). Clickable; double-click flies to it.
//   - "T#" label at the segment midpoint.
// All entities carry the standard pick tags `_kind` and `_idx`, plus
// a private `_role` for color mutation.
const THERMAL_LINE_BLACK     = Color.fromCssColorString('#000000')
const THERMAL_LINE_WHITE     = Color.WHITE
const CENTER_LINE_WIDTH      = 5
const ENDPOINT_DOT_PIXEL_SIZE = 8
// Subtract this from a thermal's estimated air velocity (W) before
// looking it up in the climb-color scale. The track-side climb scale
// is calibrated on the pilot's GPS climb rate, which lags the air's
// true vertical velocity by roughly one paraglider polar sink.
// Subtracting it converts thermal W back into "implied pilot climb in
// still air", landing thermal cylinders and center-line bands across
// the same color scale the rest of the track uses — and giving more
// visible spread between weak and strong thermals than coloring W
// directly (where weak thermals already saturate the warm end).
const THERMAL_COLOR_OFFSET   = 1.5


// Returns {flat, byIndex}. `flat` is the array the FlightLayer adds to
// viewer.entities (in build order). `byIndex[s]` is the entities for
// thermal s, used by applyThermalColors to mutate colors in place.
const buildThermalLines = (flight, scales) => {
  const t = flight.track
  const out = {flat: [], byIndex: []}
  if (!t.elevationData || !t.thermals) return out
  const climbScale = scales && scales.climb
  const cosLat0 = Math.cos(t.lat[t.lat.length >> 1])
  const R_E     = 6371000
  const off     = t.geoidOffset || 0
  for (let s = 0; s < t.thermals.length; s++) {
    const [a, b] = t.thermals[s]
    const c0  = t.coord(a)
    const c1  = t.coord(b)
    const mid = c0.halfwayTo(c1)
    const ents = []

    for (const c of [c0, c1]) {
      const dot = new Entity({
        position: Cartesian3.fromDegrees(c.lonDeg, c.latDeg, c.ele + off),
        point: {
          pixelSize:    ENDPOINT_DOT_PIXEL_SIZE,
          color:        THERMAL_LINE_BLACK,
          outlineColor: Color.WHITE,
          outlineWidth: 1,
        },
      })
      dot._kind = 'thermal'
      dot._idx  = s
      dot._role = 'dot'
      ents.push(dot)
    }

    // Centerline is rendered as a Primitive in buildThermalCenters,
    // separately from these dots/labels. A single PolylineGeometry per
    // segment with per-vertex colors gives proper miter joins between
    // bands and smooth color interpolation along the line.

    const label = new Entity({
      position: Cartesian3.fromDegrees(mid.lonDeg, mid.latDeg, mid.ele + off),
      label: {
        text:            `T${s + 1}`,
        font:            '11px sans-serif',
        fillColor:       Color.WHITE,
        outlineColor:    Color.BLACK,
        outlineWidth:    2,
        style:           LabelStyle.FILL_AND_OUTLINE,
        pixelOffset:     new Cartesian2(8, -14),
        showBackground:  true,
        backgroundColor: Color.BLACK.withAlpha(0.6),
      },
    })
    label._kind = 'thermal'
    label._idx  = s
    label._role = 'label'
    ents.push(label)

    out.byIndex.push(ents)
    for (const e of ents) out.flat.push(e)
  }
  return out
}


// Mutate dot/center colors for each thermal: white if selected, black
// otherwise. Labels are unaffected.
// Mutate dot colors for each thermal: white if selected, black
// otherwise. Center-line segments are climb-colored at build time
// and not touched by selection. Labels are unaffected. selectedIdx
// of -1 (or any out-of-range value) means no thermal is selected,
// in which case every dot draws in its default unselected style.
const applyThermalColors = (byIndex, selectedIdx) => {
  for (let s = 0; s < byIndex.length; s++) {
    const isSel = s == selectedIdx
    const dotColor   = isSel ? THERMAL_LINE_WHITE : THERMAL_LINE_BLACK
    const dotOutline = isSel ? Color.BLACK        : Color.WHITE
    for (const e of byIndex[s]) {
      if (e._role == 'dot') {
        e.point.color        = dotColor
        e.point.outlineColor = dotOutline
      }
    }
  }
}


const buildTask = flight => {
  const decl = flight.track.declaration
  if (!decl) return []
  const out = []

  const isNullIsland = c => c.lat == 0 && c.lon == 0

  // Iterate the interior tps only: by IGC convention the first
  // C-record is takeoff and the last is landing. Their billboards
  // would overlap the START/END icons drawn by buildRoute, and
  // they're not part of the actual task.
  const interior = decl.tps.slice(1, -1)
  for (const tp of interior) {
    if (isNullIsland(tp.coord)) continue
    out.push(new Entity({
      position: Cartesian3.fromDegrees(
        tp.coord.lonDeg, tp.coord.latDeg, 0),
      billboard: {
        image:            WAYPOINT_ICON,
        verticalOrigin:   VerticalOrigin.CENTER,
        horizontalOrigin: HorizontalOrigin.CENTER,
        heightReference:  HeightReference.CLAMP_TO_GROUND,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      },
      label: {
        text:            tp.name,
        font:            '11px sans-serif',
        fillColor:       Color.WHITE,
        outlineColor:    Color.BLACK,
        outlineWidth:    2,
        style:           LabelStyle.FILL_AND_OUTLINE,
        pixelOffset:     new Cartesian2(10, 0),
        showBackground:  true,
        backgroundColor: Color.BLACK.withAlpha(0.6),
      },
    }))
  }

  const seenRadius = new Set()
  for (const tp of interior) {
    if (!tp.radius) continue
    if (isNullIsland(tp.coord)) continue
    const key = tp.name + '|' + tp.radius
    if (seenRadius.has(key)) continue
    seenRadius.add(key)
    const ring = circleCoords(tp.coord, tp.radius)
    out.push(new Entity({
      polyline: {
        positions:     Cartesian3.fromDegreesArray(
          ring.flatMap(c => [c.lonDeg, c.latDeg])),
        width:         TASK_WIDTH,
        material:      TASK_COLOR,
        clampToGround: true,
      },
    }))
  }

  // Connect only the interior turnpoints. Null-island sentinels still
  // break the chain (no line into/out of an undeclared point).
  let prev = null
  for (const tp of interior) {
    if (isNullIsland(tp.coord)) {prev = null; continue}
    if (!prev) {prev = tp; continue}
    out.push(new Entity({
      polyline: {
        positions: Cartesian3.fromDegreesArray([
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


// Per-segment thermal core cylinders. For each thermal segment, compute
// weighted-mean (lon, lat, r, W) at altitude knots ele = k*BAND_HEIGHT
// using fixes within +/- BAND_HEIGHT/2 of the knot, weighting by
// 1/coreVar so high-confidence fixes dominate. Each band is the true
// oblique cylinder bridging consecutive knots: bottom and top centers
// at knot[k] and knot[k+1], horizontal circular cross-sections of
// radius r0/r1, parallelogram side walls. One Primitive per segment
// with one GeometryInstance per band, colored from the band's mean W
// through the climb palette.
//
// Drawn alongside the existing red thermal-segment lines under the
// same showThermals toggle; see TOGGLE_MAP in GlobeViewer.
const BAND_HEIGHT       = 25            // meters per band
const CYLINDER_ALPHA    = 0.35
const N_SIDES           = 24
const MIN_KNOT_FIXES    = 0
const SMOOTH_HEIGHT_M   = 30            // ±meters of altitude box-averaged into each knot for visual smoothing


// One Geometry covering an entire thermal column: K rings of N_SIDES
// vertices, smooth normals across rings (each ring's vertex normals are
// purely radial in its local east-north plane, shared between the bands
// above and below since vertices aren't duplicated at boundaries), and
// a per-vertex `color` attribute set from each ring's W via climbScale.
// Triangle-stripped between consecutive rings. Renders as one draw call
// per thermal with smooth shading and smooth color interpolation along
// the column.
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
    const r  = kn.r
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
        componentDatatype: ComponentDatatype.DOUBLE,
        componentsPerAttribute: 3,
        values: pos,
      }),
      normal: new GeometryAttribute({
        componentDatatype: ComponentDatatype.FLOAT,
        componentsPerAttribute: 3,
        values: norm,
      }),
      color: new GeometryAttribute({
        componentDatatype: ComponentDatatype.FLOAT,
        componentsPerAttribute: 4,
        values: col,
      }),
    },
    indices:        idx,
    primitiveType:  PrimitiveType.TRIANGLES,
    boundingSphere: BoundingSphere.fromVertices(pos),
  })
}


// Custom shaders for the per-vertex-colored thermal column. WebGL 2 /
// GLSL ES 3.00 syntax (`in`/`out` instead of `attribute`/`varying`,
// `out_FragColor` instead of `gl_FragColor`). Cesium's Primitive pipeline
// encodes the high-precision `position` Float64Array into position3DHigh
// / position3DLow vertex attributes; czm_computePosition recombines them
// at the eye-relative origin. The `color` and `normal` attributes pass
// through the pipeline unchanged.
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


// Fragment shader: simple view-direction diffuse with ambient floor.
// abs(dot(N, V)) gives a double-sided look on the open translucent
// cylinder so back-facing triangles aren't black.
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


// Legacy per-band oblique-cylinder geometry. No longer used by the
// thermal column path (replaced by buildColumnGeometry above) but kept
// in case other call sites reference it; safe to remove if unused.
const obliqueCylinderGeometry = (c0, c1, r0, r1) => {
  const m0 = Transforms.eastNorthUpToFixedFrame(c0)
  const m1 = Transforms.eastNorthUpToFixedFrame(c1)
  const e0x = m0[0], e0y = m0[1], e0z = m0[2]
  const n0x = m0[4], n0y = m0[5], n0z = m0[6]
  const e1x = m1[0], e1y = m1[1], e1z = m1[2]
  const n1x = m1[4], n1y = m1[5], n1z = m1[6]
  const N    = N_SIDES
  const pos  = new Float64Array(N * 6)         // 2N vertices, xyz each
  const norm = new Float32Array(N * 6)
  for (let i = 0; i < N; i++) {
    const th = 2 * Math.PI * i / N
    const c  = Math.cos(th), s = Math.sin(th)
    // bottom ring
    const bo = i * 3
    pos[bo    ] = c0.x + r0 * (c * e0x + s * n0x)
    pos[bo + 1] = c0.y + r0 * (c * e0y + s * n0y)
    pos[bo + 2] = c0.z + r0 * (c * e0z + s * n0z)
    norm[bo    ] = c * e0x + s * n0x
    norm[bo + 1] = c * e0y + s * n0y
    norm[bo + 2] = c * e0z + s * n0z
    // top ring
    const to = (N + i) * 3
    pos[to    ] = c1.x + r1 * (c * e1x + s * n1x)
    pos[to + 1] = c1.y + r1 * (c * e1y + s * n1y)
    pos[to + 2] = c1.z + r1 * (c * e1z + s * n1z)
    norm[to    ] = c * e1x + s * n1x
    norm[to + 1] = c * e1y + s * n1y
    norm[to + 2] = c * e1z + s * n1z
  }
  const idx = new Uint16Array(N * 6)           // 2N triangles, 3 indices each
  for (let i = 0; i < N; i++) {
    const j = (i + 1) % N
    const o = i * 6
    idx[o    ] = i        ; idx[o + 1] = j        ; idx[o + 2] = N + j
    idx[o + 3] = i        ; idx[o + 4] = N + j    ; idx[o + 5] = N + i
  }
  return new Geometry({
    attributes: {
      position: new GeometryAttribute({
        componentDatatype: ComponentDatatype.DOUBLE,
        componentsPerAttribute: 3,
        values: pos,
      }),
      normal: new GeometryAttribute({
        componentDatatype: ComponentDatatype.FLOAT,
        componentsPerAttribute: 3,
        values: norm,
      }),
    },
    indices:        idx,
    primitiveType:  PrimitiveType.TRIANGLES,
    boundingSphere: BoundingSphere.fromVertices(pos),
  })
}


// Walk fixes in [a, b], accumulate weighted means at altitude knots.
// Returns sorted Map(k -> {lon, lat, r, W}) where k = knot index.
const buildSegmentKnots = (track, a, b, cosLat0, R_E) => {
  const knots = new Map()    // k -> sums
  for (let i = a; i <= b; i++) {
    const cx = track.coreX[i], cy = track.coreY[i]
    const r  = track.coreRadius[i], w = track.coreStrength[i]
    const v  = track.coreVar[i],    e = track.ele[i]
    if (!Number.isFinite(cx) || !Number.isFinite(cy)) continue
    if (!Number.isFinite(r)  || !Number.isFinite(w))  continue
    if (!Number.isFinite(v)  || v <= 0)               continue
    const wt = 1 / v
    // Knots at e = k*BAND_HEIGHT.  Each fix contributes to the nearest
    // two knots (bracketing) so the boundary between bands aligns
    // exactly: the top of band k uses the same knot as the bottom of
    // band k+1, no stair-step. Fix at exact knot altitude contributes
    // to that knot only.
    const ks = Math.floor(e / BAND_HEIGHT)
    for (const k of [ks, ks + 1]) {
      const dh = Math.abs(e - k * BAND_HEIGHT)
      if (BAND_HEIGHT / 2 < dh) continue
      const coreLon = track.lon[i] + cx / (R_E * cosLat0)
      const coreLat = track.lat[i] + cy / R_E
      let knot = knots.get(k)
      if (!knot) {
        knot = {sumLon: 0, sumLat: 0, sumR: 0, sumW: 0, sumWt: 0, n: 0}
        knots.set(k, knot)
      }
      knot.sumLon += wt * coreLon
      knot.sumLat += wt * coreLat
      knot.sumR   += wt * r
      knot.sumW   += wt * w
      knot.sumWt  += wt
      knot.n++
    }
  }
  // Reduce sums to means and drop sparse knots.
  const out = new Map()
  for (const [k, knot] of knots) {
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


// Mutate `knots` in place: fill missing integer indices between the
// bracketing existing knots via linear interpolation, then box-average
// every knot over ±halfWin neighbors (lon, lat, r, W). Smoothing
// removes high-frequency jitter from the per-fix fits while preserving
// large-scale altitude trends. halfWin <= 0 disables smoothing.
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


// Half-window in band units, derived from SMOOTH_HEIGHT_M. Always >= 0.
const smoothHalfWin = () => Math.max(0, Math.round(SMOOTH_HEIGHT_M / BAND_HEIGHT))


// Returns Primitive[] (one per thermal segment) of true oblique cylinder
// meshes per BAND_HEIGHT band, colored by the band's mean coreStrength.
const buildThermalCylinders = (flight, scales) => {
  const t = flight.track
  if (!t.coreX || !t.thermals || !t.thermals.length) return []
  const climbScale = scales && scales.climb
  if (!climbScale) return []
  const cosLat0 = Math.cos(t.lat[t.lat.length >> 1])
  const R_E     = 6371000
  const off     = t.geoidOffset || 0
  // Output stays aligned with t.thermals: out[s] is the Primitive for
  // thermal s, or `null` when the segment is degenerate (no usable
  // bands). Consumers skip nulls. Keeping the array in lockstep with
  // t.thermals lets selection / visibility code index cyls[s]
  // directly without a separate idx→position lookup.
  const out = []

  for (let s = 0; s < t.thermals.length; s++) {
    const [a, b] = t.thermals[s]
    const knots = buildSegmentKnots(t, a, b, cosLat0, R_E)
    if (knots.size < 2) {out.push(null); continue}
    fillAndSmoothKnots(knots, smoothHalfWin())
    const ksAll = [...knots.keys()].sort((p, q) => p - q)
    const geom = buildColumnGeometry(knots, ksAll, climbScale, off)
    if (!geom) {out.push(null); continue}
    out.push(new Primitive({
      geometryInstances: new GeometryInstance({
        geometry: geom,
        // Standard pick tag so cylinder hits are routed identically
        // to line/dot/label hits in the GlobeViewer pick handler.
        id: {_kind: 'thermal', _idx: s},
      }),
      appearance:       buildColumnAppearance(),
      asynchronous:     false,
      // Keep our custom `color` vertex attribute intact; the default
      // compress pipeline doesn't know about it.
      compressVertices: false,
    }))
  }
  return out
}


// Returns Primitive[] (one per thermal segment) — single PolylineGeometry
// per segment with per-vertex colors, so Cesium renders the centerline
// as one continuous polyline with proper miter joins and smooth color
// interpolation along the line (instead of one Entity polyline per band
// with hard joins and flat colors per band).
const buildThermalCenters = (flight, scales) => {
  const t = flight.track
  if (!t.coreX || !t.thermals || !t.thermals.length) return []
  const climbScale = scales && scales.climb
  if (!climbScale) return []
  const cosLat0 = Math.cos(t.lat[t.lat.length >> 1])
  const R_E     = 6371000
  const off     = t.geoidOffset || 0
  const out     = []

  for (let s = 0; s < t.thermals.length; s++) {
    const [a, b] = t.thermals[s]
    const knots = buildSegmentKnots(t, a, b, cosLat0, R_E)
    if (knots.size < 2) {out.push(null); continue}
    fillAndSmoothKnots(knots, smoothHalfWin())
    const ksAll = [...knots.keys()].sort((p, q) => p - q)
    const positions = []
    const colors    = []
    for (const k of ksAll) {
      const kn = knots.get(k)
      positions.push(Cartesian3.fromDegrees(
        kn.lon * 180 / Math.PI, kn.lat * 180 / Math.PI,
        k * BAND_HEIGHT + off))
      const rgba = climbScale.color(kn.W - THERMAL_COLOR_OFFSET)
      colors.push(new Color(rgba[0], rgba[1], rgba[2], 1))
    }
    if (positions.length < 2) {out.push(null); continue}
    out.push(new Primitive({
      geometryInstances: new GeometryInstance({
        geometry: new PolylineGeometry({
          positions,
          width:           CENTER_LINE_WIDTH,
          colors,
          colorsPerVertex: true,
          arcType:         ArcType.NONE,
        }),
        id: {_kind: 'thermal', _idx: s, _role: 'center'},
      }),
      appearance:   new PolylineColorAppearance(),
      asynchronous: false,
    }))
  }
  return out
}


// Shadow wall: one entity holding the vertical wall geometry. When the
// flight has terrainHeights sampled, the wall's bottom follows the
// terrain. Without it, Cesium clamps to the ellipsoid surface.
const buildShadowWall = flight => {
  const track = flight.track
  if (track.lat.length < 2) return []
  const off = track.geoidOffset || 0
  const wall = {
    positions: cartesians(track, 0, track.lat.length, off),
    material:  SHADOW_FILL,
    outline:   false,
  }
  if (flight.terrainHeights) {
    // Patch NaN entries (terrain provider gaps) with the fix's own
    // (offset-corrected) altitude so the wall geometry stays
    // well-defined; the wall collapses to zero height locally rather
    // than glitching.
    const src = flight.terrainHeights
    const ele = track.ele
    let hasNaN = false
    for (let i = 0; i < src.length; i++)
      if (!Number.isFinite(src[i])) {hasNaN = true; break}
    if (hasNaN) {
      const safe = new Float32Array(src.length)
      for (let i = 0; i < src.length; i++)
        safe[i] = Number.isFinite(src[i]) ? src[i] : ele[i] + off
      wall.minimumHeights = safe
    } else wall.minimumHeights = src
  }
  return [new Entity({wall})]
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
  const off = flight.track.geoidOffset || 0

  const lineMaterial = Color.WHITE

  for (const leg of route.legs) {
    out.push(new Entity({
      polyline: {
        positions: Cartesian3.fromDegreesArrayHeights([
          leg.a.lon, leg.a.lat, leg.a.ele + off,
          leg.b.lon, leg.b.lat, leg.b.ele + off,
        ]),
        width:             TRACK_WIDTH,
        material:          lineMaterial,
        depthFailMaterial: lineMaterial,
      },
    }))
  }

  // Turnpoint markers (anchored at center on the fix's altitude).
  const tps = route.tps || []
  for (const tp of tps) {
    out.push(new Entity({
      position: Cartesian3.fromDegrees(tp.lon, tp.lat, tp.ele + off),
      billboard: {
        image:           TURNPOINT_ICON,
        verticalOrigin:  VerticalOrigin.CENTER,
        horizontalOrigin: HorizontalOrigin.CENTER,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      },
    }))
  }

  // Start (takeoff) and end (landing) markers at the first and last
  // track fixes. Clamped to terrain because IGC altitudes are
  // orthometric (above geoid) while Cesium's positioning is
  // ellipsoidal — passing the raw ele puts the icon ~50m underground
  // in mountainous regions where the geoid-ellipsoid offset is large.
  // CLAMP_TO_GROUND lets Cesium resolve the icon against terrain
  // directly, which is also visually right (the pilot really took
  // off from / landed on that surface).
  const t = flight.track
  const n = t.lat.length
  if (2 <= n) {
    const deg = i => [t.lon[i] * 180 / Math.PI, t.lat[i] * 180 / Math.PI]
    const [lo0, la0] = deg(0)
    const [loN, laN] = deg(n - 1)
    out.push(new Entity({
      position: Cartesian3.fromDegrees(lo0, la0, 0),
      billboard: {
        image: START_ICON,
        verticalOrigin:   VerticalOrigin.CENTER,
        horizontalOrigin: HorizontalOrigin.CENTER,
        heightReference:  HeightReference.CLAMP_TO_GROUND,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      },
    }))
    out.push(new Entity({
      position: Cartesian3.fromDegrees(loN, laN, 0),
      billboard: {
        image: END_ICON,
        verticalOrigin:   VerticalOrigin.CENTER,
        horizontalOrigin: HorizontalOrigin.CENTER,
        heightReference:  HeightReference.CLAMP_TO_GROUND,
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
  shadowWall: f => buildShadowWall(f),
  task:       f => buildTask(f),
  route:      f => buildRoute(f),
}

const PRIMITIVE_BUILDERS = {
  thermalCylinders: (f, scales) => buildThermalCylinders(f, scales),
  thermalCenters:   (f, scales) => buildThermalCenters(f, scales),
}


export class FlightLayer {
  constructor(flight, scales, coloringKey, trailOpts = null) {
    this.flight = flight
    this.scales = scales
    this.coloringKey = coloringKey
    // trailOpts = {windowS, fadeFrac} when trail mode is on, null when
    // off. Either way the underlying primitive is the same custom
    // GLSL ribbon — we only flip the trailEnabled uniform.
    this.trailOpts = trailOpts
    this.viewer = null
    // Per-kind selected index. -1 means nothing selected for that kind.
    // Updated via setSelected({thermal, glide, dive, routeLeg, waypoint}).
    this.selected = {
      thermal: -1, glide: -1, dive: -1, routeLeg: -1, waypoint: -1,
    }
    // Per-kind entity[][] for color mutation. Filled in _ensure when
    // each group is first built.
    this.thermalByIndex = []
    this.glideByIndex   = []
    this.diveByIndex    = []

    this.trackColl = this._buildTrackPrimitive()
    // Tracks the user-driven visibility of THIS flight (i.e. whether the
    // pilot is hidden via the side list or "Show only selected"). Used
    // to gate dependent primitives like the thermal-traces overlay.
    this.trackVisible = true

    // Thermal-traces (Lagrangian parcel projections). Built lazily on
    // first show because the geometry is much heavier than the track.
    // null until built; may also be null after build if the flight has
    // no qualifying tracers.
    this.tracesColl    = null
    this.tracesEnabled = false

    // null entries are built on first visibility request.
    this.entityGroups = {
      shadowWall: null, thermals: null, glides: null, dives: null,
      task: null, route: null,
    }
    this.primitiveGroups = {
      thermalCylinders: null,
      thermalCenters:   null,
    }
  }


  attach(viewer) {
    if (this.viewer) return
    this.viewer = viewer
    viewer.scene.primitives.add(this.trackColl)
    if (this.tracesColl) {
      viewer.scene.primitives.add(this.tracesColl)
      this._tracesAttached = true
      this.tracesColl.show = this.tracesEnabled && this.trackVisible
    }
    for (const ents of Object.values(this.entityGroups))
      if (ents) for (const e of ents) viewer.entities.add(e)
    for (const prims of Object.values(this.primitiveGroups))
      if (prims) for (const p of prims) if (p) viewer.scene.primitives.add(p)
  }


  detach(viewer) {
    if (!this.viewer) return
    viewer.scene.primitives.remove(this.trackColl)
    if (this.tracesColl && this._tracesAttached) {
      try {viewer.scene.primitives.remove(this.tracesColl)} catch (e) {}
      this._tracesAttached = false
    }
    for (const ents of Object.values(this.entityGroups))
      if (ents) for (const e of ents) viewer.entities.remove(e)
    for (const prims of Object.values(this.primitiveGroups))
      if (prims) for (const p of prims) if (p) viewer.scene.primitives.remove(p)
    this.viewer = null
  }


  // Rebuild only the track collection in place. Cheap because it's
  // a single primitive replacement, not thousands of entity ops.
  // trailOpts: omit (undefined) to leave the current trail mode
  // unchanged, pass an object {windowS, fadeFrac} to enter trail mode,
  // or pass null to exit trail mode.
  //
  // Note: this does NOT rebuild thermal-traces. Tracer colors depend
  // only on the climb scale (not on the active coloring key), so they
  // are invariant under coloring-mode changes. Membership changes that
  // shift the climb scale require a separate `rebuildTraces` call from
  // the caller.
  rebuildTrack(viewer, coloringKey, trailOpts) {
    this.coloringKey = coloringKey
    if (trailOpts !== undefined) this.trailOpts = trailOpts
    if (this.viewer) viewer.scene.primitives.remove(this.trackColl)
    this.trackColl = this._buildTrackPrimitive()
    if (this.viewer) viewer.scene.primitives.add(this.trackColl)
  }


  // Rebuild thermal-traces if they're currently enabled. Used when the
  // climb scale shifts (membership change) and the cached per-tracer
  // colors are stale. No-op when traces are disabled or never built.
  rebuildTraces(viewer) {
    if (!this.tracesColl) return
    if (this.viewer && this._tracesAttached) {
      try {viewer.scene.primitives.remove(this.tracesColl)} catch (e) {}
      this._tracesAttached = false
    }
    this.tracesColl = null
    if (!this.tracesEnabled) return
    if (!this._ensureTracesPrimitive()) return
    if (this.viewer) {
      viewer.scene.primitives.add(this.tracesColl)
      this._tracesAttached = true
      this.tracesColl.show = this.trackVisible
    }
  }


  // Build the traces primitive once (lazy) and stash on this.tracesColl.
  // Returns true if a primitive is now available, false if there are no
  // qualifying tracers for this flight.
  _ensureTracesPrimitive() {
    if (this.tracesColl) return true
    const scale = this.scales.climb
    const prim = buildTracesPrimitive(this.flight, scale)
    if (!prim) return false
    // Sync the existing trail uniforms onto the freshly-built primitive.
    const u = prim._pgvTracesMaterial.uniforms
    if (this.trailOpts) {
      u.windowS      = this.trailOpts.windowS
      u.fadeFrac     = this.trailOpts.fadeFrac
      u.trailEnabled = 1
    } else {
      u.trailEnabled = 0
    }
    this.tracesColl = prim
    return true
  }


  // Toggle thermal-traces visibility. Builds the primitive on first
  // enable; subsequent toggles flip the primitive's `.show` flag in
  // place. Visibility AND the parent track's visibility both have to
  // be true for the traces to render.
  setTracesEnabled(enabled) {
    enabled = !!enabled
    this.tracesEnabled = enabled
    if (enabled) {
      if (!this._ensureTracesPrimitive()) return
      if (this.viewer && !this._tracesAttached) {
        this.viewer.scene.primitives.add(this.tracesColl)
        this._tracesAttached = true
      }
    }
    if (this.tracesColl)
      this.tracesColl.show = enabled && this.trackVisible
  }


  // Single rendering path for visible tracks: the custom GLSL ribbon
  // primitive. Trail mode is just a uniform on the same primitive, so
  // toggling it never rebuilds geometry.
  _buildTrackPrimitive() {
    const key   = this.coloringKey
    const scale = this.scales[key]
    if (key == 'hidden') return new PolylineCollection()
    const prim = buildTrailPrimitive(this.flight, key, scale)
    const u    = prim._pgvTrailMaterial.uniforms
    if (this.trailOpts) {
      u.windowS      = this.trailOpts.windowS
      u.fadeFrac     = this.trailOpts.fadeFrac
      u.trailEnabled = 1
    } else {
      u.trailEnabled = 0
    }
    return prim
  }


  // Update the trail's currentTime uniform. tWall is an absolute UNIX
  // seconds timestamp (matching track.t). No-op outside trail mode.
  setTrailTime(tWall) {
    const prim = this.trackColl
    if (prim && prim._pgvTrailMaterial)
      prim._pgvTrailMaterial.uniforms.currentTime = tWall - prim._pgvTrailT0
    const tprim = this.tracesColl
    if (tprim && tprim._pgvTracesMaterial)
      tprim._pgvTracesMaterial.uniforms.currentTime = tWall - tprim._pgvTracesT0
  }


  // Push windowS / fadeFrac / on-off changes without rebuilding geometry.
  setTrailParams({windowS, fadeFrac, enabled}) {
    if (enabled != null) {
      this.trailOpts = enabled
        ? (this.trailOpts || {windowS: 60, fadeFrac: 0.25})
        : null
    }
    if (this.trailOpts) {
      if (windowS  != null) this.trailOpts.windowS  = windowS
      if (fadeFrac != null) this.trailOpts.fadeFrac = fadeFrac
    }
    const apply = mat => {
      if (!mat) return
      const u = mat.uniforms
      if (enabled  != null) u.trailEnabled = enabled ? 1 : 0
      if (windowS  != null) u.windowS      = windowS
      if (fadeFrac != null) u.fadeFrac     = fadeFrac
    }
    apply(this.trackColl?._pgvTrailMaterial)
    apply(this.tracesColl?._pgvTracesMaterial)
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


  // Drop the thermal-related entity group + cylinder primitive group
  // so the next syncVisibility pass rebuilds them from the current
  // track.core* arrays. Used when the active thermal model changes
  // and the underlying analysis data has been swapped.
  rebuildThermals() {
    this._release('thermals')
    this._releasePrim('thermalCylinders')
    this._releasePrim('thermalCenters')
  }


  // Build a group lazily and add to viewer if attached. Thermals,
  // glides, and dives use builders that return {flat, byIndex}; we
  // cache the byIndex array (per-item entity lists) on the layer for
  // setSelected to mutate later, and apply the current selection
  // colors immediately. Other groups return a plain Entity[].
  _ensure(group) {
    if (this.entityGroups[group]) return this.entityGroups[group]
    let ents
    if (group == 'thermals') {
      const built = buildThermalLines(this.flight, this.scales)
      this.thermalByIndex = built.byIndex
      applyThermalColors(built.byIndex, this.selected.thermal)
      ents = built.flat
    } else if (group == 'glides') {
      const built = buildAnalysis(this.flight, this.flight.track.glides,
                                  GLIDE_COLOR, 'glide')
      this.glideByIndex = built.byIndex
      applyAnalysisColors(built.byIndex, GLIDE_COLOR, this.selected.glide)
      ents = built.flat
    } else if (group == 'dives') {
      const built = buildAnalysis(this.flight, this.flight.track.dives,
                                  DIVE_COLOR, 'dive')
      this.diveByIndex = built.byIndex
      applyAnalysisColors(built.byIndex, DIVE_COLOR, this.selected.dive)
      ents = built.flat
    } else
      ents = ENTITY_BUILDERS[group](this.flight)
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
    if (group == 'thermals') this.thermalByIndex = []
    else if (group == 'glides') this.glideByIndex = []
    else if (group == 'dives')  this.diveByIndex  = []
  }


  // Mirror of _ensure for Primitive groups (custom Cesium geometry like
  // the oblique thermal cylinders, which live on viewer.scene.primitives
  // rather than viewer.entities).
  _ensurePrim(group) {
    if (this.primitiveGroups[group]) return this.primitiveGroups[group]
    const prims = PRIMITIVE_BUILDERS[group](this.flight, this.scales)
    this.primitiveGroups[group] = prims
    if (this.viewer) for (const p of prims) if (p) this.viewer.scene.primitives.add(p)
    return prims
  }


  _releasePrim(group) {
    const prims = this.primitiveGroups[group]
    if (!prims) return
    if (this.viewer) for (const p of prims) if (p) this.viewer.scene.primitives.remove(p)
    this.primitiveGroups[group] = null
  }


  setTrackVisible(v) {
    this.trackVisible = v
    this.trackColl.show = v
    if (this.tracesColl)
      this.tracesColl.show = v && this.tracesEnabled
  }


  setShadowVisible(v) {
    if (!v) return this._release('shadowWall')
    for (const e of this._ensure('shadowWall')) e.show = true
  }


  setEntityGroupVisible(group, v) {
    if (!v) return this._release(group)
    for (const e of this._ensure(group)) e.show = true
  }


  // Update per-kind selection. Cheap: mutates colors of existing
  // entities in place, no rebuild. Cylinders are unaffected (they're
  // colored by climb strength). Route/waypoint highlighting in 3D not
  // yet implemented; selection state is still tracked for the panels.
  setSelected(sel) {
    if (sel.thermal != this.selected.thermal) {
      this.selected.thermal = sel.thermal
      applyThermalColors(this.thermalByIndex, this.selected.thermal)
    }
    if (sel.glide != this.selected.glide) {
      this.selected.glide = sel.glide
      applyAnalysisColors(this.glideByIndex, GLIDE_COLOR, this.selected.glide)
    }
    if (sel.dive != this.selected.dive) {
      this.selected.dive = sel.dive
      applyAnalysisColors(this.diveByIndex, DIVE_COLOR, this.selected.dive)
    }
    this.selected.routeLeg = sel.routeLeg
    this.selected.waypoint = sel.waypoint
  }


  // Restrict per-item visibility within the metric layers (thermals,
  // glides, dives + thermal cylinders). `filter`:
  //   null                  → no restriction; all items visible
  //   {kind, idx}           → only that one item visible across the
  //                           three metric layers; other kinds and
  //                           other indices within `kind` are hidden.
  // Operates only on already-built groups; does not force a build.
  // Group-level visibility (the tab-driven setEntityGroupVisible
  // calls) still gates whether anything is shown at all — this
  // method just hides individual entities/primitives within an
  // already-active group.
  applyMetricFilter(filter) {
    const SHOW_ALL = filter == null
    const showKind = filter && filter.kind
    const showIdx  = filter && filter.idx
    const visit = (kind, byIndex) => {
      for (let s = 0; s < byIndex.length; s++) {
        const visible = SHOW_ALL || (kind == showKind && s == showIdx)
        for (const e of byIndex[s]) e.show = visible
      }
    }
    visit('thermal', this.thermalByIndex)
    visit('glide',   this.glideByIndex)
    visit('dive',    this.diveByIndex)
    const visitPrims = prims => {
      if (!prims) return
      for (let s = 0; s < prims.length; s++) {
        if (!prims[s]) continue
        prims[s].show = SHOW_ALL || ('thermal' == showKind && s == showIdx)
      }
    }
    visitPrims(this.primitiveGroups.thermalCylinders)
    visitPrims(this.primitiveGroups.thermalCenters)
  }


  setPrimitiveGroupVisible(group, v) {
    if (!v) return this._releasePrim(group)
    for (const p of this._ensurePrim(group)) if (p) p.show = true
  }


  // BoundingSphere covering all coords. Used by camera.flyTo.
  boundingSphere() {
    const t = this.flight.track
    return BoundingSphere.fromPoints(
      cartesians(t, 0, t.lat.length, t.geoidOffset || 0))
  }
}
