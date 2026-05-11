// Cesium adapters for line rendering. Two buckets, two adapters:
//
//   simpleLineEntity({coords, color, ...opts}) → Cesium Entity
//     Static bucket: waypoint legs, route legs. Few vertices, flat colour,
//     optional ground clamping or depth-fail material. Wraps Entity.polyline.
//
//   ribbonPrimitive(ribbonData, {halfWidthPx, timeHorizon}) → Cesium Primitive
//     Gradient/dynamic bucket: track ribbon, thermal traces. Custom GLSL
//     shader with per-vertex colour, screen-space pixel widening,
//     trail-mode time fade, and (optional) confidence fade for projected
//     lines. Consumes pure-JS ribbon data from `lineData.js`.
//
// The intent is that callers do their app-specific data assembly (which
// fixes, what colour, what gradient) in plain JS and then call one of
// these adapters. Cesium imports stay confined to this module.

import {
  Appearance, BoundingSphere, Cartesian3, Color, ComponentDatatype,
  Entity, Geometry, GeometryAttribute, GeometryInstance, Material,
  Primitive, PrimitiveType,
} from 'cesium'


// Normalise a colour input: Cesium Color, CSS string, or [r,g,b,a].
const toCesiumColor = c =>
  c instanceof Color   ? c
  : typeof c == 'string' ? Color.fromCssColorString(c)
  : Array.isArray(c)     ? new Color(c[0], c[1], c[2], c[3] ?? 1)
                         : Color.WHITE


// ---- Unified ribbon shader (track + thermal traces + thermal centers) -
//
// Vertex inputs:
//   position3DHigh/Low — Cesium auto-splits Float64 positions.
//   nextDelta          — world-space delta to the next point along the
//                        polyline. Used for line widening (both modes).
//   color, side        — per-vertex colour and ±1 widening direction.
//   time               — per-vertex timestamp (track: fix time; traces:
//                        tracer origin time). Drives trail-mode fade.
//   dtTrace            — per-vertex projected-time offset from origin
//                        (track passes 0; traces pass dAlt/W). Drives
//                        confidence fade.
//
// Widening modes (chosen per primitive at material construction):
//   halfWidthPx > 0 — constant pixel width regardless of zoom.
//                     Used for track (1.5 px) and thermal traces (0.75 px).
//   halfWidthM  > 0 — constant world-space metres. Ribbon billboards
//                     around the line direction, perpendicular to the
//                     view. Used for the thermal centerline so it scales
//                     with the surrounding cylinder.
//   Exactly one should be > 0 per primitive.
//
// Fragment-shader uniforms:
//   currentTime, windowS, fadeFrac, trailEnabled — trail-mode controls.
//   timeHorizon — confidence-fade horizon in seconds; 0 disables.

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
    // World-space widening: billboard the ribbon around the line
    // direction, perpendicular to the view direction (camera is at the
    // origin in eye-relative space, so the to-camera vector is
    // -normalize(p0.xyz)). Result: a ribbon whose thickness in metres is
    // constant, so it scales naturally with surrounding world geometry.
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
  // Confidence fade (projected lines only — track passes timeHorizon=0).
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
// primitives don't share state.
let _ribbonMatId = 0

const buildRibbonMaterial = (halfWidthPx, halfWidthM, timeHorizon) => {
  const mat = new Material({
    fabric: {
      type: `PgvRibbonMaterial${_ribbonMatId++}`,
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
  // Cesium normally suffixes uniform names with the material id so multiple
  // materials can share a program. Our custom VS/FS reference the bare
  // names, so we expose them unsuffixed in the draw-command uniform map.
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


const buildRibbonAppearance = material => new Appearance({
  material,
  vertexShaderSource:   RIBBON_VS,
  fragmentShaderSource: RIBBON_FS,
  translucent:          true,
  closed:               false,
  renderState:          Appearance.getDefaultRenderState(true, false, undefined),
})


// Create a Cesium Primitive from pure-JS ribbon data.
//
//   ribbonData:  output of buildRibbon (see lineData.js)
//   halfWidthPx: pixel half-width for screen-space widening (track 1.5,
//                traces 0.75). Pass 0 to use halfWidthM instead.
//   halfWidthM:  metres half-width for world-space widening (centerline
//                ~2 m). Pass 0 to use halfWidthPx instead.
//   timeHorizon: confidence-fade horizon in seconds; pass 0 for non-
//                projected lines, >0 for projected ones (traces).
//   id:          forwarded to GeometryInstance.id for scene-picking.
//
// The returned primitive carries `_pgvRibbonMaterial` so the caller can
// update uniforms (currentTime, windowS, fadeFrac, trailEnabled) at
// runtime without rebuilding geometry.
export const ribbonPrimitive = (
  ribbonData, {halfWidthPx = 0, halfWidthM = 0, timeHorizon = 0, id} = {},
) => {
  const geom = new Geometry({
    attributes: {
      position: new GeometryAttribute({
        componentDatatype:      ComponentDatatype.DOUBLE,
        componentsPerAttribute: 3,
        values:                 ribbonData.position,
      }),
      nextDelta: new GeometryAttribute({
        componentDatatype:      ComponentDatatype.FLOAT,
        componentsPerAttribute: 3,
        values:                 ribbonData.nextDelta,
      }),
      color: new GeometryAttribute({
        componentDatatype:      ComponentDatatype.FLOAT,
        componentsPerAttribute: 4,
        values:                 ribbonData.color,
      }),
      time: new GeometryAttribute({
        componentDatatype:      ComponentDatatype.FLOAT,
        componentsPerAttribute: 1,
        values:                 ribbonData.time,
      }),
      dtTrace: new GeometryAttribute({
        componentDatatype:      ComponentDatatype.FLOAT,
        componentsPerAttribute: 1,
        values:                 ribbonData.dt,
      }),
      side: new GeometryAttribute({
        componentDatatype:      ComponentDatatype.FLOAT,
        componentsPerAttribute: 1,
        values:                 ribbonData.side,
      }),
    },
    indices:        ribbonData.indices,
    primitiveType:  PrimitiveType.TRIANGLES,
    boundingSphere: ribbonData.position.length
                    ? BoundingSphere.fromVertices(ribbonData.position)
                    : new BoundingSphere(),
  })
  const material   = buildRibbonMaterial(halfWidthPx, halfWidthM, timeHorizon)
  const appearance = buildRibbonAppearance(material)
  const prim = new Primitive({
    geometryInstances: new GeometryInstance({geometry: geom, id}),
    appearance,
    asynchronous: false,
  })
  prim._pgvRibbonMaterial = material
  return prim
}


// Build a Cesium Entity holding a simple polyline.
//
//   coords:      flat array — [lon, lat] pairs (degrees) when withAlt=false,
//                or [lon, lat, alt] triples (degrees, metres) when withAlt=true
//   color:       Cesium Color | CSS string | [r,g,b,a]
//   width:       pixels
//   groundClamp: clampToGround — waypoint legs hug the ground; route legs
//                are drawn at altitude
//   depthFail:   add depthFailMaterial=color so the line shows through terrain
//                (used by route legs that can dip into a ridge)
//   withAlt:     interpret coords as triples (with altitude) rather than pairs
export const simpleLineEntity = ({
  coords, color = Color.WHITE, width = 2,
  groundClamp = false, depthFail = false, withAlt = false,
}) => {
  const cesiumColor = toCesiumColor(color)
  const positions   = withAlt
    ? Cartesian3.fromDegreesArrayHeights(coords)
    : Cartesian3.fromDegreesArray(coords)
  return new Entity({
    polyline: {
      positions, width,
      material:          cesiumColor,
      clampToGround:     groundClamp,
      depthFailMaterial: depthFail ? cesiumColor : undefined,
    },
  })
}
