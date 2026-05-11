// Thermal endpoint markers and labels. Per thermal:
//   - endpoint dots at the segment entry and exit fixes (marks where
//     the detector declared start/end);
//   - "T#" label at the segment midpoint.
//
// Coloured by selection: white for the user's selected thermal in the
// Thermals panel, black otherwise. The cylinder and the centerline are
// rendered by separate layers (thermalColumnLayer).

import {
  Cartesian2, Cartesian3, Color, Entity, LabelStyle,
} from 'cesium'
import {IndexedGroup, entityAdapter} from '../sceneGroups.js'


const THERMAL_LINE_BLACK     = Color.fromCssColorString('#000000')
const THERMAL_LINE_WHITE     = Color.WHITE
const ENDPOINT_DOT_PIXEL_SIZE = 8


// Build the per-thermal entity buckets. Each bucket is the list of
// entities (two dots + one label) for one thermal segment.
const buildThermalMarkers = flight => {
  const t = flight.track
  if (!t.elevationData || !t.thermals) return []
  const off = t.geoidOffset || 0
  const buckets = []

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

    buckets.push(ents)
  }
  return buckets
}


// Mutate dot colours for each thermal: white if selected, black
// otherwise. Labels are unaffected.
const paint = (buckets, selectedIdx) => {
  for (let s = 0; s < buckets.length; s++) {
    const isSel      = s == selectedIdx
    const dotColor   = isSel ? THERMAL_LINE_WHITE : THERMAL_LINE_BLACK
    const dotOutline = isSel ? Color.BLACK        : Color.WHITE
    for (const e of buckets[s]) {
      if (e._role == 'dot') {
        e.point.color        = dotColor
        e.point.outlineColor = dotOutline
      }
    }
  }
}


export const makeThermalMarkersLayer = () => new IndexedGroup({
  build:    flight => buildThermalMarkers(flight),
  adapter:  entityAdapter,
  paint,
  kindName: 'thermal',
})
