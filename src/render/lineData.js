// Pure-JS ribbon data assembly. No Cesium imports.
//
// `buildRibbon` triangulates one or more polylines into interleaved
// vertex/index buffers ready for the unified ribbon shader in
// `lineRenderer.js`. Each polyline contributes 2 vertices per point
// (left and right of centerline) plus 2 triangles per consecutive
// point pair. Polylines are independent — no triangles span polyline
// boundaries — so the same builder handles the single-track-ribbon
// case and the many-thermal-traces case.


// Build interleaved ribbon vertex data from one or more polylines.
//
// Each polyline must have:
//   positions: Float64Array(3·P) — (x, y, z) world Cartesians
//   colors:    Float32Array(4·P) — (r, g, b, a) per point in [0, 1]
//   times:     Float32Array(P)   — per-point timestamp (for trail fade)
//   dts:       Float32Array(P) | null — per-point time-from-origin (for
//                                       trace confidence fade); null for
//                                       non-projected lines like track
//
// Returns:
//   position:  Float64Array(3·2V)   — V = total points across all polylines
//   nextDelta: Float32Array(3·2V)   — world-space delta to the next point
//   color:     Float32Array(4·2V)
//   time:      Float32Array(2V)
//   dt:        Float32Array(2V)
//   side:      Float32Array(2V)     — −1 (left) or +1 (right)
//   indices:   Uint32Array(6·sum(P_i − 1))
export const buildRibbon = polylines => {
  let totalP   = 0
  let totalTri = 0
  for (const p of polylines) {
    const P = p.times.length
    totalP += P
    if (P >= 2) totalTri += P - 1
  }
  const V = totalP * 2

  const position  = new Float64Array(V * 3)
  const nextDelta = new Float32Array(V * 3)
  const color     = new Float32Array(V * 4)
  const time      = new Float32Array(V)
  const dt        = new Float32Array(V)
  const side      = new Float32Array(V)
  const indices   = new Uint32Array(totalTri * 6)

  let vBase = 0
  let iIdx  = 0

  for (const p of polylines) {
    const P = p.times.length
    if (P == 0) continue
    const {positions, colors, times} = p
    const dts = p.dts

    for (let i = 0; i < P; i++) {
      // Last point reuses the previous step's outgoing direction so the
      // ribbon doesn't kink at the end.
      const j    = i < P - 1 ? i + 1 : i - 1
      const sign = i < P - 1 ? +1 : -1
      const dx = (positions[j * 3    ] - positions[i * 3    ]) * sign
      const dy = (positions[j * 3 + 1] - positions[i * 3 + 1]) * sign
      const dz = (positions[j * 3 + 2] - positions[i * 3 + 2]) * sign

      for (let k = 0; k < 2; k++) {
        const v = vBase + i * 2 + k
        position [v * 3    ] = positions[i * 3    ]
        position [v * 3 + 1] = positions[i * 3 + 1]
        position [v * 3 + 2] = positions[i * 3 + 2]
        nextDelta[v * 3    ] = dx
        nextDelta[v * 3 + 1] = dy
        nextDelta[v * 3 + 2] = dz
        color    [v * 4    ] = colors[i * 4    ]
        color    [v * 4 + 1] = colors[i * 4 + 1]
        color    [v * 4 + 2] = colors[i * 4 + 2]
        color    [v * 4 + 3] = colors[i * 4 + 3]
        time     [v] = times[i]
        dt       [v] = dts ? dts[i] : 0
        side     [v] = k == 0 ? -1 : 1
      }
    }

    // Two triangles per consecutive point pair.
    for (let i = 0; i < P - 1; i++) {
      const a = vBase + i * 2, b = a + 1
      const c = a + 2,         d = c + 1
      indices[iIdx++] = a; indices[iIdx++] = b; indices[iIdx++] = c
      indices[iIdx++] = b; indices[iIdx++] = d; indices[iIdx++] = c
    }

    vBase += P * 2
  }

  return {position, nextDelta, color, time, dt, side, indices}
}
