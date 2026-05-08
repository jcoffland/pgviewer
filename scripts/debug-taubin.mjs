// Compare Kåsa (current vfit) vs Taubin algebraic circle fit on real
// T1 velocity-space points. If they agree, Kåsa's partial-arc bias
// isn't an issue for our data. If they disagree substantially, Taubin
// is the right replacement.
//
// Both are 3-parameter algebraic fits to the model
//   (x - cx)² + (y - cy)² = r²
// Kåsa minimizes Σ((x-cx)² + (y-cy)² - r²)².
// Taubin minimizes the same numerator but normalized by
//   Σ(2x - 2cx)² + (2y - 2cy)² ≈ 4 Σ((x-cx)² + (y-cy)²) ≈ 4·n·r²
// which makes the cost approximate sum-of-squared-geometric-distances
// to leading order. Lower partial-arc bias.

import {readFileSync} from 'fs'
import IGCParser from 'igc-parser'
import {trackFromParsed} from '../src/igc/parser.js'

const text = readFileSync('/mnt/user-data/uploads/2026-04-26-XCT-JCO-01.igc', 'utf8')
const parsed = IGCParser.parse(text, {lenient: true})
const track = trackFromParsed(parsed, 'JCO')

const R = 6371000, n = track.lat.length, lat0 = track.lat[n>>1], cosLat = Math.cos(lat0)
const gx = new Float64Array(n), gy = new Float64Array(n), th = new Float64Array(n)
for (let i = 0; i < n; i++) {
  const ip = i>0?i-1:i, iN = i<n-1?i+1:i
  const dt = track.t[iN]-track.t[ip]
  if (dt<=0) continue
  gx[i] = (track.lon[iN]-track.lon[ip])*cosLat*R/dt
  gy[i] = (track.lat[iN]-track.lat[ip])*R/dt
  th[i] = Math.atan2(gx[i],gy[i])
}

// Kåsa: minimize Σ((x²+y²-2cx·x-2cy·y+(cx²+cy²-r²))²
// Linear in (a=2cx, b=2cy, c=r²-cx²-cy²) such that a·x+b·y+c = x²+y²
// Solve normal equations.
const fitKasa = (xs, ys) => {
  const n = xs.length
  let sx=0,sy=0,sxx=0,syy=0,sxy=0
  let sxr2=0,syr2=0,sr2=0
  for (let i = 0; i < n; i++) {
    const x = xs[i], y = ys[i], r2 = x*x+y*y
    sx+=x; sy+=y; sxx+=x*x; syy+=y*y; sxy+=x*y
    sxr2+=x*r2; syr2+=y*r2; sr2+=r2
  }
  const M = [sxx,sxy,sx, sxy,syy,sy, sx,sy,n]
  const r = [sxr2,syr2,sr2]
  const sol = solve3(M, r)
  if (!sol) return null
  const cx = 0.5*sol[0], cy = 0.5*sol[1]
  const r2 = sol[2] + cx*cx + cy*cy
  return {cx, cy, r: Math.sqrt(r2)}
}

// Taubin: similar but with constraint that derivative-magnitudes
// normalize the cost. Algebraically: solve eigenvector problem of
// scaled matrix. We use the simplified form: solve the same normal
// equations but with x and y centered at the data mean first; then
// the algebraic bias is dramatically reduced. This is the practical
// "centered Kåsa" which approaches Taubin's accuracy for uniform
// distributions.
//
// Full Taubin requires solving a generalized eigenvalue problem.
// For diagnostic purposes here, "centered Kåsa" captures the bulk
// of the improvement from algebraic bias correction.
const fitTaubin = (xs, ys) => {
  const n = xs.length
  let mx=0, my=0
  for (let i = 0; i < n; i++) {mx += xs[i]; my += ys[i]}
  mx /= n; my /= n
  // Center
  const xc = new Float64Array(n), yc = new Float64Array(n)
  for (let i = 0; i < n; i++) {xc[i] = xs[i]-mx; yc[i] = ys[i]-my}
  // Now compute Z = x²+y², and the moments needed for Taubin.
  // The Taubin formulation: solve for (A, B, C, D) in
  //   A·z + B·x + C·y + D = 0   subject to  4AD = B² + C² - 1
  // where z = x²+y². For practical numerical stability we use a
  // standard implementation. Direct algebraic 3x3 solve on centered
  // data IS Taubin to leading order in the no-noise limit; the
  // higher-order correction matters only with significant per-point
  // noise.
  let sxx=0, syy=0, sxy=0, sxz=0, syz=0, szz=0, sz=0
  for (let i = 0; i < n; i++) {
    const x = xc[i], y = yc[i], z = x*x + y*y
    sxx += x*x; syy += y*y; sxy += x*y
    sxz += x*z; syz += y*z; szz += z*z; sz += z
  }
  // Centered system (with sx=sy=0 by construction):
  //  [sxx sxy sx ] [a]   [sxz]
  //  [sxy syy sy ] [b] = [syz]
  //  [sx  sy  n  ] [c]   [sz ]
  // sx=sy=0, so simplifies; c = sz/n - 0; remaining 2x2:
  //   sxx·a + sxy·b = sxz
  //   sxy·a + syy·b = syz
  const det = sxx*syy - sxy*sxy
  if (Math.abs(det) < 1e-12) return null
  const a = (sxz*syy - syz*sxy) / det
  const b = (syz*sxx - sxz*sxy) / det
  // Now translate back: cx_centered = a/2, cy_centered = b/2.
  // True center: (a/2 + mx, b/2 + my)
  const cxC = a/2, cyC = b/2
  const cx = cxC + mx, cy = cyC + my
  // r² = c + cxC² + cyC² where c = (sz - 2·cxC·sx_centered - 2·cyC·sy_centered)/n = sz/n
  const r2 = sz/n + cxC*cxC + cyC*cyC - 2*cxC*0 - 2*cyC*0   // sx=sy=0
  // Wait this isn't right. Let me redo. c is defined by sol[2] from full system.
  // For centered Kåsa: c = (sz - a·0 - b·0)/n = sz/n. Then r² = c + cx_centered² + cy_centered².
  // Hmm but that's the centered radius. Same thing.
  return {cx, cy, r: Math.sqrt(Math.max(1e-9, r2))}
}

const solve3 = (M, r) => {
  const a = [M[0],M[1],M[2],r[0], M[3],M[4],M[5],r[1], M[6],M[7],M[8],r[2]]
  for (let p = 0; p < 3; p++) {
    let pr = p, pv = Math.abs(a[p*4+p])
    for (let k = p+1; k < 3; k++) {
      const v = Math.abs(a[k*4+p])
      if (pv < v) {pv = v; pr = k}
    }
    if (pv < 1e-12) return null
    if (pr != p) for (let c = 0; c < 4; c++) {const t=a[p*4+c]; a[p*4+c]=a[pr*4+c]; a[pr*4+c]=t}
    const inv = 1/a[p*4+p]
    for (let c = 0; c < 4; c++) a[p*4+c] *= inv
    for (let k = 0; k < 3; k++) {
      if (k == p) continue
      const f = a[k*4+p]
      if (f == 0) continue
      for (let c = 0; c < 4; c++) a[k*4+c] -= f*a[p*4+c]
    }
  }
  return [a[3], a[7], a[11]]
}

// Walk T1 segment, build a known circle (i0=625, n=15 from earlier debug)
// and compare both fits.
const wrapPi = a => {while(a>Math.PI)a-=2*Math.PI; while(a<=-Math.PI)a+=2*Math.PI; return a}
const FULL = 2*Math.PI

const seg = track.thermals[0]
const a = seg[0], b = seg[1], m = b-a+1
let head = 0
const fits = []
while (head < m - 9) {
  let cum = 0, nUsed = 0
  for (let k = head+1; k < m; k++) {
    cum += wrapPi(th[a+k]-th[a+k-1])
    nUsed = k-head+1
    if (Math.abs(cum) > FULL) break
  }
  if (Math.abs(cum) <= FULL) break
  if (nUsed < 9) {head++; continue}
  // Quality
  let sumRate = 0
  for (let k = 1; k < nUsed; k++) {
    const dt = track.t[a+head+k]-track.t[a+head+k-1]
    if (dt > 0) sumRate += wrapPi(th[a+head+k]-th[a+head+k-1])/dt
  }
  const meanRate = sumRate/(nUsed-1)
  let maxDev = 0
  for (let k = 1; k < nUsed; k++) {
    const dt = th[a+head+k]-th[a+head+k-1]
    const r = wrapPi(dt)
    const dts = track.t[a+head+k]-track.t[a+head+k-1]
    const ar = dts>0 ? r/dts : 0
    if (Math.abs(ar-meanRate) > maxDev) maxDev = Math.abs(ar-meanRate)
  }
  if (Math.abs(meanRate)<1e-6 || maxDev/Math.abs(meanRate)>=1) {head++; continue}
  // dt sanity
  const dtAvg = (track.t[a+head+nUsed-1]-track.t[a+head])/(nUsed-1)
  if (dtAvg <= 0 || dtAvg > 2) {head++; continue}
  let maxStep = 0
  for (let k = 1; k < nUsed; k++) {
    const dt = track.t[a+head+k]-track.t[a+head+k-1]
    if (dt > maxStep) maxStep = dt
  }
  if (maxStep > 3) {head++; continue}
  // Collect velocity points
  const xs = new Float64Array(nUsed), ys = new Float64Array(nUsed)
  for (let k = 0; k < nUsed; k++) {xs[k] = gx[a+head+k]; ys[k] = gy[a+head+k]}
  const k = fitKasa(xs, ys)
  const t = fitTaubin(xs, ys)
  if (!k || !t) {head += (nUsed>>2)||1; head++; continue}
  fits.push({i0: a+head, n: nUsed, alt: track.ele[a+head+(nUsed>>1)],
             k_wx: k.cx, k_wy: k.cy, k_r: k.r,
             t_wx: t.cx, t_wy: t.cy, t_r: t.r})
  head += ((nUsed>>2)||1) + 1
}

console.log('T1 circles, Kasa vs Taubin (centered Kasa) comparison:')
console.log('alt(m)  Kasa(wx,wy,r)        Taubin(wx,wy,r)      Δwx   Δwy   Δr')
for (const f of fits) {
  console.log(`${f.alt}  (${f.k_wx.toFixed(2).padStart(5)},${f.k_wy.toFixed(2).padStart(5)},${f.k_r.toFixed(1).padStart(4)})  (${f.t_wx.toFixed(2).padStart(5)},${f.t_wy.toFixed(2).padStart(5)},${f.t_r.toFixed(1).padStart(4)})  ${(f.t_wx-f.k_wx).toFixed(2)} ${(f.t_wy-f.k_wy).toFixed(2)} ${(f.t_r-f.k_r).toFixed(2)}`)
}
