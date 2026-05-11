// Vertical shadow wall under the track. When the flight has
// terrainHeights sampled, the wall's bottom follows the terrain; without
// it, Cesium clamps to the ellipsoid surface.

import {Cartesian3, Color, Entity} from 'cesium'
import {entityAdapter}             from '../sceneGroup.js'
import {Group}                     from '../group.js'


const SHADOW_FILL = Color.fromCssColorString('#000000').withAlpha(0.3)


export class ShadowLayer extends Group {
  adapter = entityAdapter

  build(flight) {
    const track = flight.track
    if (track.lat.length < 2) return []
    const off = track.geoidOffset || 0

    const flat = new Array(track.lat.length * 3)
    for (let i = 0; i < track.lat.length; i++) {
      flat[i * 3    ] = track.lon[i] * 180 / Math.PI
      flat[i * 3 + 1] = track.lat[i] * 180 / Math.PI
      flat[i * 3 + 2] = track.ele[i] + off
    }
    const wall = {
      positions: Cartesian3.fromDegreesArrayHeights(flat),
      material:  SHADOW_FILL,
      outline:   false,
    }
    if (flight.terrainHeights) {
      // Patch NaN entries (terrain provider gaps) with the fix's own
      // (offset-corrected) altitude so the wall stays well-defined; it
      // collapses to zero height locally rather than glitching.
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
}
