// Ribbon — Cesium Primitive wrapper for the unified gradient line
// renderer (track ribbon, thermal traces, thermal centerlines). Owns
// the GLSL shader pair, the Material/Appearance pair, the per-instance
// uniforms, and the trail-mode update plumbing.
//
// Vertex widening modes (set per-instance at construction):
//   halfWidthPx > 0 — constant pixel width regardless of zoom.
//                     Used for track (1.5 px) and thermal traces (1 px).
//   halfWidthM  > 0 — constant world-space metres. Ribbon billboards
//                     around the line direction, perpendicular to the
//                     view. Used for the thermal centerline so it scales
//                     with the surrounding cylinder.
//   Exactly one should be > 0 per instance.

import {
  Appearance, BoundingSphere, ComponentDatatype, Geometry,
  GeometryAttribute, GeometryInstance, Material, Primitive,
  PrimitiveType,
} from 'cesium'


// ---- shader pair ----

const RIBBON_VS = `
in vec3 position3DHigh;
in vec3 position3DLow;
in vec3 nextDelta;
in vec4 color;
in float time;
in float dtTrace;
in float side;
in float batchId;

out vec4 v_color;
out float v_time;
out float v_dtTrace;
out float v_side;

uniform float halfWidthPx;
uniform float halfWidthM;

void main() {
  vec4 p0 = czm_computePosition();
  vec4 csOut;

  if (halfWidthM > 0.0) {
    // World-space widening: billboard around the line direction,
    // perpendicular to the view direction. Camera is at the origin in
    // eye-relative space, so the to-camera vector is -normalize(p0.xyz).
    vec3 toCam   = -normalize(p0.xyz);
    vec3 lineDir = normalize(nextDelta);
    vec3 perp    = normalize(cross(lineDir, toCam));
    p0.xyz += perp * (side * halfWidthM);
    csOut = czm_modelViewProjectionRelativeToEye * p0;
  } else {
    // Screen-space widening: offset the projected vertex by halfWidthPx
    // pixels perpendicular to the projected line direction.
    vec4 p1   = p0 + vec4(nextDelta, 0.0);
    vec4 cs0  = czm_modelViewProjectionRelativeToEye * p0;
    vec4 cs1  = czm_modelViewProjectionRelativeToEye * p1;

    vec2 vp    = czm_viewport.zw;
    vec2 ndc0  = cs0.xy / cs0.w;
    vec2 ndc1  = cs1.xy / cs1.w;
    vec2 dirPx = (ndc1 - ndc0) * 0.5 * vp;
    float len  = length(dirPx);
    vec2 dirN  = (len > 1e-6) ? (dirPx / len) : vec2(1.0, 0.0);
    vec2 nrmPx = vec2(-dirN.y, dirN.x) * side * halfWidthPx;
    vec2 nrmNdc = nrmPx / vp * 2.0;

    cs0.xy += nrmNdc * cs0.w;
    csOut = cs0;
  }

  v_color   = color;
  v_time    = time;
  v_dtTrace = dtTrace;
  v_side    = side;
  gl_Position = csOut;
}
`

const RIBBON_FS = `
in vec4 v_color;
in float v_time;
in float v_dtTrace;
in float v_side;

uniform float currentTime;
uniform float windowS;
uniform float fadeFrac;
uniform float trailEnabled;
uniform float timeHorizon;

void main() {
  // Confidence fade (projected lines only — non-projected pass timeHorizon=0).
  float confAlpha = 1.0;
  if (timeHorizon > 0.0) {
    confAlpha = max(0.0, 1.0 - abs(v_dtTrace) / timeHorizon);
    if (confAlpha <= 0.0) discard;
  }

  // Trail-mode fade.
  float trailAlpha = 1.0;
  if (trailEnabled > 0.5) {
    float dt0 = currentTime - v_time;
    if (dt0 > windowS || dt0 < 0.0) discard;
    float fadeStart = windowS * (1.0 - fadeFrac);
    if (dt0 > fadeStart && fadeFrac > 0.0)
      trailAlpha = (windowS - dt0) / max(windowS * fadeFrac, 1e-6);
  }

  // Cross-line AA on |v_side| → 1.0 at the edge, 0.0 at the center.
  float aa      = fwidth(v_side);
  float aaAlpha = 1.0 - smoothstep(1.0 - aa, 1.0, abs(v_side));

  out_FragColor = vec4(v_color.rgb,
                       v_color.a * confAlpha * trailAlpha * aaAlpha);
}
`


// Material fabric type names must be unique across the scene (Cesium
// caches shader programs by type). Append a counter so multiple
// instances don't share state.
let _matId = 0


const buildMaterial = (halfWidthPx, halfWidthM, timeHorizon) => {
  const mat = new Material({
    fabric: {
      type: `PgvRibbonMaterial${_matId++}`,
      uniforms: {
        currentTime:  0,
        windowS:      60,
        fadeFrac:     0.25,
        trailEnabled: 0,
        halfWidthPx,
        halfWidthM,
        timeHorizon,
      },
      source: 'czm_material czm_getMaterial(czm_materialInput m) ' +
              '{ return czm_getDefaultMaterial(m); }',
    },
    translucent: true,
  })
  // Cesium normally suffixes uniform names with the material id so
  // multiple materials can share a program. Our custom VS/FS reference
  // the bare names, so we expose them unsuffixed in the draw-command
  // uniform map.
  const u = mat.uniforms
  mat._uniforms = {
    currentTime:  () => u.currentTime,
    windowS:      () => u.windowS,
    fadeFrac:     () => u.fadeFrac,
    trailEnabled: () => u.trailEnabled,
    halfWidthPx:  () => u.halfWidthPx,
    halfWidthM:   () => u.halfWidthM,
    timeHorizon:  () => u.timeHorizon,
  }
  return mat
}


const buildAppearance = material => new Appearance({
  material,
  vertexShaderSource:   RIBBON_VS,
  fragmentShaderSource: RIBBON_FS,
  translucent:          true,
  closed:               false,
  renderState:          Appearance.getDefaultRenderState(true, false, undefined),
})


const buildGeometry = data => new Geometry({
  attributes: {
    position: new GeometryAttribute({
      componentDatatype:      ComponentDatatype.DOUBLE,
      componentsPerAttribute: 3, values: data.position,
    }),
    nextDelta: new GeometryAttribute({
      componentDatatype:      ComponentDatatype.FLOAT,
      componentsPerAttribute: 3, values: data.nextDelta,
    }),
    color: new GeometryAttribute({
      componentDatatype:      ComponentDatatype.FLOAT,
      componentsPerAttribute: 4, values: data.color,
    }),
    time: new GeometryAttribute({
      componentDatatype:      ComponentDatatype.FLOAT,
      componentsPerAttribute: 1, values: data.time,
    }),
    dtTrace: new GeometryAttribute({
      componentDatatype:      ComponentDatatype.FLOAT,
      componentsPerAttribute: 1, values: data.dt,
    }),
    side: new GeometryAttribute({
      componentDatatype:      ComponentDatatype.FLOAT,
      componentsPerAttribute: 1, values: data.side,
    }),
  },
  indices:        data.indices,
  primitiveType:  PrimitiveType.TRIANGLES,
  boundingSphere: data.position.length
                  ? BoundingSphere.fromVertices(data.position)
                  : new BoundingSphere(),
})


export class Ribbon {
  // data:       RibbonData
  // halfWidthPx, halfWidthM, timeHorizon, id — see file-top comment
  constructor(data, {halfWidthPx = 0, halfWidthM = 0, timeHorizon = 0, id} = {}) {
    this.material = buildMaterial(halfWidthPx, halfWidthM, timeHorizon)
    this.primitive = new Primitive({
      geometryInstances: new GeometryInstance({
        geometry: buildGeometry(data),
        id,
      }),
      appearance:   buildAppearance(this.material),
      asynchronous: false,
    })
    this.t0 = 0
  }

  // Set/get the rendered visibility on the underlying Cesium primitive.
  get show() { return this.primitive.show }
  set show(v) { this.primitive.show = v }

  // Origin timestamp for the trail-mode currentTime offset. Set by the
  // owning layer once it knows the first-fix time of the source data.
  setT0(t0) { this.t0 = t0 }

  // Update currentTime uniform. tWall is an absolute UNIX seconds
  // timestamp (matching the source data's time origin).
  setTrailTime(tWall) {
    this.material.uniforms.currentTime = tWall - this.t0
  }

  // Push trailOpts onto the uniforms. trailOpts = null disables trail
  // mode; an object {windowS, fadeFrac} enables it.
  applyTrailOpts(trailOpts) {
    const u = this.material.uniforms
    if (trailOpts) {
      u.windowS      = trailOpts.windowS
      u.fadeFrac     = trailOpts.fadeFrac
      u.trailEnabled = 1
    } else {
      u.trailEnabled = 0
    }
  }
}
