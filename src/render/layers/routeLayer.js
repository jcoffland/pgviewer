// Scored XC route: white legs (with depth-fail so they show through
// terrain), turnpoint icons at each leg endpoint, plus start/end
// markers at the flight's actual takeoff and landing positions. Empty
// when the flight has no scoring data.

import {
  Cartesian3, Color, Entity, HeightReference, HorizontalOrigin,
  VerticalOrigin,
} from 'cesium'
import {TURNPOINT_ICON, START_ICON, END_ICON} from '../../icons/routeIcons.js'
import {entityAdapter} from '../sceneGroup.js'
import {Group}         from '../group.js'
import {SimpleLine}    from '../simpleLine.js'


const TRACK_WIDTH = 2


export class RouteLayer extends Group {
  adapter = entityAdapter

  build(flight) {
    const route = flight.score && flight.score.route
    if (!route || !route.legs || !route.legs.length) return []
    const out = []
    const off = flight.track.geoidOffset || 0

    for (const leg of route.legs)
      out.push(new SimpleLine({
        coords:    [leg.a.lon, leg.a.lat, leg.a.ele + off,
                    leg.b.lon, leg.b.lat, leg.b.ele + off],
        color:     Color.WHITE,
        width:     TRACK_WIDTH,
        depthFail: true,
        withAlt:   true,
      }).entity)

    // Turnpoint markers at each leg endpoint.
    for (const tp of route.tps || []) {
      out.push(new Entity({
        position: Cartesian3.fromDegrees(tp.lon, tp.lat, tp.ele + off),
        billboard: {
          image:            TURNPOINT_ICON,
          verticalOrigin:   VerticalOrigin.CENTER,
          horizontalOrigin: HorizontalOrigin.CENTER,
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        },
      }))
    }

    // Start (takeoff) and end (landing) markers at the first and last
    // track fixes. Clamped to terrain because IGC altitudes are
    // orthometric while Cesium's positioning is ellipsoidal — passing
    // the raw ele puts the icon ~50m underground in mountainous regions.
    const t = flight.track
    const n = t.lat.length
    if (2 <= n) {
      const deg = i => [t.lon[i] * 180 / Math.PI, t.lat[i] * 180 / Math.PI]
      const [lo0, la0] = deg(0)
      const [loN, laN] = deg(n - 1)
      for (const [coords, image] of [[[lo0, la0], START_ICON],
                                     [[loN, laN], END_ICON]]) {
        out.push(new Entity({
          position: Cartesian3.fromDegrees(coords[0], coords[1], 0),
          billboard: {
            image,
            verticalOrigin:   VerticalOrigin.CENTER,
            horizontalOrigin: HorizontalOrigin.CENTER,
            heightReference:  HeightReference.CLAMP_TO_GROUND,
            disableDepthTestDistance: Number.POSITIVE_INFINITY,
          },
        }))
      }
    }

    return out
  }
}
