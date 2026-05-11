// Tiny linear-algebra helpers shared across analysis modules.


// Solve 3x3 linear system M · x = r by Gauss elimination with partial
// pivoting. M is row-major flat array of length 9; r is length 3.
// Returns length-3 array or null if singular.
export const solve3x3 = (M, r) => {
  const a = [M[0], M[1], M[2], r[0],
             M[3], M[4], M[5], r[1],
             M[6], M[7], M[8], r[2]]
  for (let p = 0; p < 3; p++) {
    let pr = p
    let pv = Math.abs(a[p * 4 + p])
    for (let k = p + 1; k < 3; k++) {
      const v = Math.abs(a[k * 4 + p])
      if (pv < v) {pv = v; pr = k}
    }
    if (pv < 1e-12) return null
    if (pr != p)
      for (let c = 0; c < 4; c++) {
        const tmp = a[p * 4 + c]
        a[p * 4 + c] = a[pr * 4 + c]
        a[pr * 4 + c] = tmp
      }
    const inv = 1 / a[p * 4 + p]
    for (let c = 0; c < 4; c++) a[p * 4 + c] *= inv
    for (let k = 0; k < 3; k++) {
      if (k == p) continue
      const f = a[k * 4 + p]
      if (f == 0) continue
      for (let c = 0; c < 4; c++) a[k * 4 + c] -= f * a[p * 4 + c]
    }
  }
  return [a[3], a[7], a[11]]
}
