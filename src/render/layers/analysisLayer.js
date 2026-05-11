// Glide / dive analysis layer. Per segment:
//   - a line between segment start and end (white when selected,
//     otherwise the base colour);
//   - a midpoint marker with a stats label ("G1", "D3", ...).
//
// The same builder serves both glides and dives, parameterised by base
// colour and kind name.

import {
  Cartesian2, Cartesian3, Color, Entity, LabelStyle,
} from 'cesium'
import {IndexedGroup, entityAdapter} from '../sceneGroups.js'


const ANALYSIS_WIDTH = 3


// Build per-segment entity buckets. Each bucket is a [line, marker]
// pair (label is bundled with the marker entity).
const buildAnalysis = (flight, slices, baseColor, kind) => {
  if (!flight.track.elevationData || !slices.length) return []
  const t   = flight.track
  const off = t.geoidOffset || 0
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
        material: baseColor,
      },
    })
    line._kind = kind
    line._idx  = s
    line._role = 'line'
    ents.push(line)

    const labelText = (kind == 'glide' ? 'G' : 'D') + (s + 1)
    const marker = new Entity({
      position: Cartesian3.fromDegrees(mid.lonDeg, mid.latDeg, mid.ele + off),
      point: {
        pixelSize:    6,
        color:        baseColor,
        outlineColor: Color.BLACK,
        outlineWidth: 1,
      },
      label: {
        text:            labelText,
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

    buckets.push(ents)
  }
  return buckets
}


// Paint factory: closes over `baseColor`. White when selected.
const makePaint = baseColor => (buckets, selectedIdx) => {
  for (let s = 0; s < buckets.length; s++) {
    const isSel = s == selectedIdx
    const c     = isSel ? Color.WHITE : baseColor
    for (const e of buckets[s]) {
      if (e._role == 'line')        e.polyline.material = c
      else if (e._role == 'marker') e.point.color       = c
    }
  }
}


// Slice picker: returns either glides or dives off the flight track,
// matching the `kind`.
const slicesFor = (flight, kind) =>
  kind == 'glide' ? flight.track.glides : flight.track.dives


export const makeAnalysisLayer = ({kind, color}) => new IndexedGroup({
  build:    flight => buildAnalysis(flight, slicesFor(flight, kind), color, kind),
  adapter:  entityAdapter,
  paint:    makePaint(color),
  kindName: kind,
})
