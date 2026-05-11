// SimpleLine — Cesium Entity wrapper for the static-bucket lines
// (waypoint legs, route legs). Few vertices, flat colour, optional
// ground clamping or depth-fail material.

import {Cartesian3, Color, Entity} from 'cesium'


// Normalise a colour input: Cesium Color, CSS string, or [r,g,b,a].
const toCesiumColor = c =>
  c instanceof Color   ? c
  : typeof c == 'string' ? Color.fromCssColorString(c)
  : Array.isArray(c)     ? new Color(c[0], c[1], c[2], c[3] ?? 1)
                         : Color.WHITE


export class SimpleLine {
  // coords:      flat array — [lon, lat] pairs (degrees) when withAlt=false,
  //              or [lon, lat, alt] triples (degrees, metres) when withAlt=true
  // color:       Cesium Color | CSS string | [r,g,b,a]
  // width:       pixels
  // groundClamp: clampToGround — waypoint legs hug the ground; route legs
  //              are drawn at altitude
  // depthFail:   add depthFailMaterial=color so the line shows through
  //              terrain (used by route legs that can dip into a ridge)
  // withAlt:     interpret coords as triples (with altitude)
  constructor({
    coords, color = Color.WHITE, width = 2,
    groundClamp = false, depthFail = false, withAlt = false,
  }) {
    const cesiumColor = toCesiumColor(color)
    const positions   = withAlt
      ? Cartesian3.fromDegreesArrayHeights(coords)
      : Cartesian3.fromDegreesArray(coords)
    this.entity = new Entity({
      polyline: {
        positions, width,
        material:          cesiumColor,
        clampToGround:     groundClamp,
        depthFailMaterial: depthFail ? cesiumColor : undefined,
      },
    })
  }
}
