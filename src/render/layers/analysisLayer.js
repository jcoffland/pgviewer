// Glide / dive analysis layer. Per segment:
//   - a line between segment start and end (white when selected,
//     otherwise the base colour);
//   - a midpoint marker with a stats label ("G1", "D3", ...).
//
// The same class serves both glides and dives, parameterised at
// construction time by kind and base colour.

import {
  Cartesian2, Cartesian3, Color, Entity, LabelStyle,
} from 'cesium'
import {entityAdapter} from '../sceneGroup.js'
import {IndexedGroup}  from '../indexedGroup.js'


const ANALYSIS_WIDTH = 3


export class AnalysisLayer extends IndexedGroup {
  adapter = entityAdapter

  // kind:  'glide' | 'dive'
  // color: Cesium Color used as the unselected line/marker colour.
  constructor(kind, color) {
    super()
    this.kindName = kind
    this.color    = color
  }

  build(flight) {
    const slices = this.kindName == 'glide'
      ? flight.track.glides
      : flight.track.dives
    if (!flight.track.elevationData || !slices || !slices.length) return []
    const t   = flight.track
    const off = t.geoidOffset || 0
    const labelPrefix = this.kindName == 'glide' ? 'G' : 'D'
    const buckets = []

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
          material: this.color,
        },
      })
      line._kind = this.kindName
      line._idx  = s
      line._role = 'line'
      ents.push(line)

      const marker = new Entity({
        position: Cartesian3.fromDegrees(mid.lonDeg, mid.latDeg, mid.ele + off),
        point: {
          pixelSize:    6,
          color:        this.color,
          outlineColor: Color.BLACK,
          outlineWidth: 1,
        },
        label: {
          text:            `${labelPrefix}${s + 1}`,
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
      marker._kind = this.kindName
      marker._idx  = s
      marker._role = 'marker'
      ents.push(marker)

      buckets.push(ents)
    }
    return buckets
  }

  paint(buckets, selectedIdx) {
    for (let s = 0; s < buckets.length; s++) {
      const c = s == selectedIdx ? Color.WHITE : this.color
      for (const e of buckets[s]) {
        if (e._role == 'line')        e.polyline.material = c
        else if (e._role == 'marker') e.point.color       = c
      }
    }
  }
}
