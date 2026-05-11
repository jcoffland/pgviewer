// Pure-JS ribbon vertex data. No Cesium imports.
//
// `new RibbonData(polylines)` triangulates one or more polylines into
// interleaved vertex / index buffers ready for the Ribbon class to wrap
// in a Cesium Primitive. Each polyline contributes 2 vertices per point
// (left + right of centerline) plus 2 triangles per consecutive point
// pair. Polylines are independent — no triangles span polyline
// boundaries — so the same builder handles the single-track-ribbon
// case and the many-thermal-traces case.


export class RibbonData {
  // polylines: array of {
  //   positions: Float64Array(3·P) of (x, y, z) world Cartesians
  //   colors:    Float32Array(4·P) of (r, g, b, a) per point in [0, 1]
  //   times:     Float32Array(P)   of per-point timestamp
  //   dts:       Float32Array(P) | null — per-point time-from-origin for
  //                                       trace confidence fade; null for
  //                                       non-projected lines like track
  // }
  //
  // After construction, exposes the typed arrays sized for the total
  // vertex count V = 2·sum(P_i):
  //   position(F64·3V), nextDelta(F32·3V), color(F32·4V),
  //   time(F32·V), dt(F32·V), side(F32·V),
  //   indices(U32·6·sum(P_i − 1)).
  constructor(polylines) {
    let totalP   = 0
    let totalTri = 0
    for (const p of polylines) {
      const P = p.times.length
      totalP += P
      if (P >= 2) totalTri += P - 1
    }
    const V = totalP * 2

    this.position  = new Float64Array(V * 3)
    this.nextDelta = new Float32Array(V * 3)
    this.color     = new Float32Array(V * 4)
    this.time      = new Float32Array(V)
    this.dt        = new Float32Array(V)
    this.side      = new Float32Array(V)
    this.indices   = new Uint32Array(totalTri * 6)

    let vBase = 0
    let iIdx  = 0

    for (const p of polylines) {
      const P = p.times.length
      if (P == 0) continue
      const {positions, colors, times} = p
      const dts = p.dts

      for (let i = 0; i < P; i++) {
        // Last point reuses the previous step's outgoing direction so
        // the ribbon doesn't kink at the end.
        const j    = i < P - 1 ? i + 1 : i - 1
        const sign = i < P - 1 ? +1 : -1
        const dx = (positions[j * 3    ] - positions[i * 3    ]) * sign
        const dy = (positions[j * 3 + 1] - positions[i * 3 + 1]) * sign
        const dz = (positions[j * 3 + 2] - positions[i * 3 + 2]) * sign

        for (let k = 0; k < 2; k++) {
          const v = vBase + i * 2 + k
          this.position [v * 3    ] = positions[i * 3    ]
          this.position [v * 3 + 1] = positions[i * 3 + 1]
          this.position [v * 3 + 2] = positions[i * 3 + 2]
          this.nextDelta[v * 3    ] = dx
          this.nextDelta[v * 3 + 1] = dy
          this.nextDelta[v * 3 + 2] = dz
          this.color    [v * 4    ] = colors[i * 4    ]
          this.color    [v * 4 + 1] = colors[i * 4 + 1]
          this.color    [v * 4 + 2] = colors[i * 4 + 2]
          this.color    [v * 4 + 3] = colors[i * 4 + 3]
          this.time     [v] = times[i]
          this.dt       [v] = dts ? dts[i] : 0
          this.side     [v] = k == 0 ? -1 : 1
        }
      }

      // Two triangles per consecutive point pair.
      for (let i = 0; i < P - 1; i++) {
        const a = vBase + i * 2, b = a + 1
        const c = a + 2,         d = c + 1
        this.indices[iIdx++] = a; this.indices[iIdx++] = b; this.indices[iIdx++] = c
        this.indices[iIdx++] = b; this.indices[iIdx++] = d; this.indices[iIdx++] = c
      }

      vBase += P * 2
    }
  }
}
