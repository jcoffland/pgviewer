// Declared task: interior turnpoints, optional radius circles, and
// legs between consecutive turnpoints. Lines clamp to the ground; the
// billboards and labels use CLAMP_TO_GROUND too.

import {
  Cartesian2, Cartesian3, Color, Entity, HeightReference,
  HorizontalOrigin, LabelStyle, VerticalOrigin,
} from 'cesium'
import {circleCoords}  from '../../analysis/coord.js'
import {WAYPOINT_ICON} from '../../icons/routeIcons.js'
import {entityAdapter} from '../sceneGroup.js'
import {Group}         from '../group.js'
import {SimpleLine}    from '../simpleLine.js'


const TASK_WIDTH = 1
const TASK_COLOR = Color.fromCssColorString('#ff33ff')

const isNullIsland = c => c.lat == 0 && c.lon == 0


export class TaskLayer extends Group {
  adapter = entityAdapter

  build(flight) {
    const decl = flight.track.declaration
    if (!decl) return []
    // Iterate interior tps only: by IGC convention the first C-record
    // is takeoff and the last is landing. Their billboards would
    // overlap the START/END icons drawn by the route layer, and they
    // aren't part of the actual task.
    const interior = decl.tps.slice(1, -1)
    const out = []

    for (const tp of interior) {
      if (isNullIsland(tp.coord)) continue
      out.push(new Entity({
        position: Cartesian3.fromDegrees(tp.coord.lonDeg, tp.coord.latDeg, 0),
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

    // Radius circles, deduped on (name, radius).
    const seenRadius = new Set()
    for (const tp of interior) {
      if (!tp.radius) continue
      if (isNullIsland(tp.coord)) continue
      const key = tp.name + '|' + tp.radius
      if (seenRadius.has(key)) continue
      seenRadius.add(key)
      const ring = circleCoords(tp.coord, tp.radius)
      out.push(new SimpleLine({
        coords:      ring.flatMap(c => [c.lonDeg, c.latDeg]),
        color:       TASK_COLOR,
        width:       TASK_WIDTH,
        groundClamp: true,
      }).entity)
    }

    // Connect consecutive interior turnpoints. Null-island sentinels
    // break the chain.
    let prev = null
    for (const tp of interior) {
      if (isNullIsland(tp.coord)) {prev = null; continue}
      if (!prev) {prev = tp; continue}
      out.push(new SimpleLine({
        coords: [prev.coord.lonDeg, prev.coord.latDeg,
                 tp.coord.lonDeg,   tp.coord.latDeg],
        color:       TASK_COLOR,
        width:       TASK_WIDTH,
        groundClamp: true,
      }).entity)
      prev = tp
    }

    return out
  }
}
