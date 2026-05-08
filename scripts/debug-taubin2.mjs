// Compare Kåsa vs Taubin (proper) on real T1 velocity-space points.
// Taubin port from Chernov's C++ reference (people.cas.uab.edu/~mosya/cl/).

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

const fitKasa = (xs, ys) => {
  const n = xs.length
  let sx=0,sy=0,sxx=0,syy=0,sxy=0
  let sxr2=0,syr2=0,sr2=0
  for (let i = 0; i < n; i++) {
    const x = xs[i], y = ys[i], r2 = x*x+y*y
    sx+=x; sy+=y; sxx+=x*x; syy+=y*y; sxy+=x*y
    sxr2+=x*r2; syr2+=y*r2; sr2+=r2
  }
  const det = sxx*(syy*n - sy*sy) - sxy*(sxy*n - sx*sy) + sx*(sxy*sy - syy*sx)
  if (Math.abs(det) < 1e-12) return null
  // 3x3 solve via cofactors
  const a = (sxr2*(syy*n - sy*sy) - sxy*(syr2*n - sy*sr2) + sx*(syr2*sy - syy*sr2)) / det
  const b = (sxx*(syr2*n - sy*sr2) - sxr2*(sxy*n - sx*sy) + sx*(sxy*sr2 - syr2*sx)) / det
  const c = (sxx*(syy*sr2 - syr2*sy) - sxy*(sxy*sr2 - sx*syr2) + sxr2*(sxy*sy - syy*sx)) / det
  const cx = a/2, cy = b/2
  const r2 = c + cx*cx + cy*cy
  if (r2 <= 0) return null
  return {cx, cy, r: Math.sqrt(r2)}
}

// Taubin fit, ported from Chernov C++.
// Centers data at mean, computes 6 moments, solves a cubic for the
// optimal eigenvalue parameter via Newton iteration.
const fitTaubin = (xs, ys) => {
  const n = xs.length
  let mx=0, my=0
  for (let i = 0; i < n; i++) {mx += xs[i]; my += ys[i]}
  mx /= n; my /= n
  let Mxx=0, Myy=0, Mxy=0, Mxz=0, Myz=0, Mzz=0
  for (let i = 0; i < n; i++) {
    const xi = xs[i] - mx, yi = ys[i] - my
    const zi = xi*xi + yi*yi
    Mxx += xi*xi; Myy += yi*yi; Mxy += xi*yi
    Mxz += xi*zi; Myz += yi*zi; Mzz += zi*zi
  }
  Mxx/=n; Myy/=n; Mxy/=n; Mxz/=n; Myz/=n; Mzz/=n
  const Mz = Mxx + Myy
  const Cov_xy = Mxx*Myy - Mxy*Mxy
  const Var_z = Mzz - Mz*Mz
  const A3 = 4*Mz
  const A2 = -3*Mz*Mz - Mzz
  const A1 = Var_z*Mz + 4*Cov_xy*Mz - Mxz*Mxz - Myz*Myz
  const A0 = Mxz*(Mxz*Myy - Myz*Mxy) + Myz*(Myz*Mxx - Mxz*Mxy) - Var_z*Cov_xy
  const A22 = A2 + A2
  const A33 = A3 + A3 + A3
  let x = 0, y = A0
  for (let iter = 0; iter < 99; iter++) {
    const Dy = A1 + x*(A22 + A33*x)
    const xnew = x - y/Dy
    if (xnew == x || !isFinite(xnew)) break
    const ynew = A0 + xnew*(A1 + xnew*(A2 + xnew*A3))
    if (Math.abs(ynew) >= Math.abs(y)) break
    x = xnew; y = ynew
  }
  const DET = x*x - x*Mz + Cov_xy
  const Xc = (Mxz*(Myy - x) - Myz*Mxy) / (DET*2)
  const Yc = (Myz*(Mxx - x) - Mxz*Mxy) / (DET*2)
  const cx = Xc + mx, cy = Yc + my
  const r = Math.sqrt(Xc*Xc + Yc*Yc + Mz)
  return {cx, cy, r}
}

const wrapPi = a => {while(a>Math.PI)a-=2*Math.PI; while(a<=-Math.PI)a+=2*Math.PI; return a}
const FULL = 2*Math.PI

// Walk T1 with the same gates as production code, comparing fits per circle.
const seg = track.thermals[0]
const a = seg[0], b = seg[1], m = b-a+1
const angRate = new Float64Array(m)
for (let k = 1; k < m; k++) {
  const dt = track.t[a+k]-track.t[a+k-1]
  if (dt > 0) angRate[k] = wrapPi(th[a+k]-th[a+k-1])/dt
}

let head = 0, suspend = 0
const fits = []
while (head < m - 9) {
  if (suspend > 0) {head += suspend; suspend = 0; continue}
  let cum = 0, nUsed = 0
  for (let k = head+1; k < m; k++) {
    cum += wrapPi(th[a+k]-th[a+k-1])
    nUsed = k-head+1
    if (Math.abs(cum) > FULL) break
  }
  if (Math.abs(cum) <= FULL) break
  if (nUsed < 9) {head++; continue}
  let sumRate = 0
  for (let k = 1; k < nUsed; k++) sumRate += angRate[head+k]
  const meanRate = sumRate/(nUsed-1)
  if (Math.abs(meanRate) < 1e-6) {head++; continue}
  let maxDev = 0
  for (let k = 1; k < nUsed; k++) {
    const d = Math.abs(angRate[head+k] - meanRate)
    if (d > maxDev) maxDev = d
  }
  if (maxDev/Math.abs(meanRate) >= 1) {head++; continue}
  const dtAvg = (track.t[a+head+nUsed-1]-track.t[a+head])/(nUsed-1)
  if (dtAvg <= 0 || dtAvg > 2) {head++; continue}
  let maxStep = 0
  for (let k = 1; k < nUsed; k++) {
    const dt = track.t[a+head+k]-track.t[a+head+k-1]
    if (dt > maxStep) maxStep = dt
  }
  if (maxStep > 3) {head++; continue}
  const xs = new Float64Array(nUsed), ys = new Float64Array(nUsed)
  for (let k = 0; k < nUsed; k++) {xs[k] = gx[a+head+k]; ys[k] = gy[a+head+k]}
  const k = fitKasa(xs, ys)
  const t = fitTaubin(xs, ys)
  if (k && t)
    fits.push({alt: track.ele[a+head+(nUsed>>1)],
               k_wx: k.cx, k_wy: k.cy, k_r: k.r,
               t_wx: t.cx, t_wy: t.cy, t_r: t.r})
  suspend = (nUsed>>2)||1
  head++
}

console.log('T1 circles, Kasa vs proper Taubin:')
console.log('alt(m)   Kasa(wx, wy, r)         Taubin(wx, wy, r)        Δwx    Δwy    Δr')
for (const f of fits) {
  const dwx = f.t_wx - f.k_wx, dwy = f.t_wy - f.k_wy, dr = f.t_r - f.k_r
  console.log(`${f.alt.toString().padStart(4)}  (${f.k_wx.toFixed(2).padStart(6)}, ${f.k_wy.toFixed(2).padStart(6)}, ${f.k_r.toFixed(1).padStart(5)})   (${f.t_wx.toFixed(2).padStart(6)}, ${f.t_wy.toFixed(2).padStart(6)}, ${f.t_r.toFixed(1).padStart(5)})   ${dwx.toFixed(2).padStart(5)}  ${dwy.toFixed(2).padStart(5)}  ${dr.toFixed(2).padStart(5)}`)
}

// Stats
let maxDwx = 0, maxDwy = 0, maxDr = 0
for (const f of fits) {
  if (Math.abs(f.t_wx-f.k_wx) > maxDwx) maxDwx = Math.abs(f.t_wx-f.k_wx)
  if (Math.abs(f.t_wy-f.k_wy) > maxDwy) maxDwy = Math.abs(f.t_wy-f.k_wy)
  if (Math.abs(f.t_r-f.k_r) > maxDr) maxDr = Math.abs(f.t_r-f.k_r)
}
console.log(`\nMax |Δwx|=${maxDwx.toFixed(2)} |Δwy|=${maxDwy.toFixed(2)} |Δr|=${maxDr.toFixed(2)}`)
