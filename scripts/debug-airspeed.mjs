// For each accepted T1 circle, compute recovered airspeed under each
// estimator that produces an airspeed (vfit, cosfit, binned). For
// closure/mean which only produce wind, derive per-circle airspeed
// as median |gv - wind| across the circle.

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

// vfit: Kasa circle fit on (gx, gy)
const vfit = (xs, ys) => {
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
  const cx = sol[0]/2, cy = sol[1]/2
  const r2 = sol[2] + cx*cx + cy*cy
  if (r2 <= 0) return null
  return {wx: cx, wy: cy, airspeed: Math.sqrt(r2)}
}

// cosfit: linear cosine fit on (h, gs)
const cosfit = (xs, ys, hs) => {
  const n = xs.length
  let s1=n, sC=0, sS=0, sCC=0, sSS=0, sCS=0
  let sG=0, sGC=0, sGS=0
  for (let k = 0; k < n; k++) {
    const cH = Math.cos(hs[k]), sH = Math.sin(hs[k])
    const gs = Math.hypot(xs[k], ys[k])
    sC += cH; sS += sH
    sCC += cH*cH; sSS += sH*sH; sCS += cH*sH
    sG += gs; sGC += gs*cH; sGS += gs*sH
  }
  const M = [s1, sC, sS, sC, sCC, sCS, sS, sCS, sSS]
  const r = [sG, sGC, sGS]
  const sol = solve3(M, r)
  if (!sol) return null
  return {airspeed: sol[0], wy: sol[1], wx: sol[2]}
}

// cosfit_prior: linear cosine fit with Tikhonov airspeed prior
const cosfitPrior = (xs, ys, hs, mu, sigmaPrior, sigmaNoise) => {
  const n = xs.length
  let s1=n, sC=0, sS=0, sCC=0, sSS=0, sCS=0
  let sG=0, sGC=0, sGS=0
  for (let k = 0; k < n; k++) {
    const cH = Math.cos(hs[k]), sH = Math.sin(hs[k])
    const gs = Math.hypot(xs[k], ys[k])
    sC += cH; sS += sH
    sCC += cH*cH; sSS += sH*sH; sCS += cH*sH
    sG += gs; sGC += gs*cH; sGS += gs*sH
  }
  const lambda = sigmaPrior <= 0 ? 0 : (sigmaNoise*sigmaNoise)/(sigmaPrior*sigmaPrior)
  const M = [s1+lambda, sC, sS, sC, sCC, sCS, sS, sCS, sSS]
  const r = [sG+lambda*mu, sGC, sGS]
  const sol = solve3(M, r)
  if (!sol) return null
  return {airspeed: sol[0], wy: sol[1], wx: sol[2]}
}

// closure: (end - start) / period of circle. Then airspeed = median(|gv - wind|).
const closure = (xs, ys, ts) => {
  const n = xs.length
  // Reconstruct positions by integrating gv (consistent with what
  // closure does in production). Or use t-weighted mean which equals
  // closure: wx = sum(gx[i]*dt[i]) / sum(dt[i]). For our purpose
  // use simple (xs[n-1] - xs[0]) interpretation needs positions, so
  // use trapezoidal integration from velocities.
  let dx = 0, dy = 0
  for (let k = 0; k < n-1; k++) {
    const dt = ts[k+1] - ts[k]
    dx += 0.5*(xs[k]+xs[k+1])*dt
    dy += 0.5*(ys[k]+ys[k+1])*dt
  }
  const period = ts[n-1] - ts[0]
  const wx = dx/period, wy = dy/period
  // Per-fix airspeed
  const aspds = []
  for (let k = 0; k < n; k++) aspds.push(Math.hypot(xs[k]-wx, ys[k]-wy))
  aspds.sort((a,b) => a-b)
  return {wx, wy, airspeed: aspds[aspds.length>>1]}
}

const wrapPi = a => {while(a>Math.PI)a-=2*Math.PI; while(a<=-Math.PI)a+=2*Math.PI; return a}
const FULL = 2*Math.PI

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
  const hs = new Float64Array(nUsed), ts = new Float64Array(nUsed)
  for (let k = 0; k < nUsed; k++) {
    xs[k] = gx[a+head+k]; ys[k] = gy[a+head+k]
    hs[k] = th[a+head+k]; ts[k] = track.t[a+head+k]
  }
  const v = vfit(xs, ys)
  const c = cosfit(xs, ys, hs)
  const cp = cosfitPrior(xs, ys, hs, 11, 1, 0.5)
  const cl = closure(xs, ys, ts)
  if (v && c && cp && cl)
    fits.push({alt: track.ele[a+head+(nUsed>>1)], n: nUsed,
               vfit_a: v.airspeed, cosfit_a: c.airspeed, cprior_a: cp.airspeed, closure_a: cl.airspeed,
               vfit_w: Math.hypot(v.wx, v.wy), cosfit_w: Math.hypot(c.wx, c.wy),
               cprior_w: Math.hypot(cp.wx, cp.wy), closure_w: Math.hypot(cl.wx, cl.wy)})
  suspend = (nUsed>>2)||1
  head++
}

console.log('T1 circles, recovered airspeed (m/s) and wind (m/s) by estimator:')
console.log('alt   n   vfit(asp,|w|)  cosfit(asp,|w|)  cprior(asp,|w|)  closure(asp,|w|)')
for (const f of fits) {
  console.log(`${f.alt.toString().padStart(4)} ${f.n.toString().padStart(2)}  ${f.vfit_a.toFixed(2).padStart(5)} ${f.vfit_w.toFixed(2).padStart(5)}   ${f.cosfit_a.toFixed(2).padStart(5)} ${f.cosfit_w.toFixed(2).padStart(5)}    ${f.cprior_a.toFixed(2).padStart(5)} ${f.cprior_w.toFixed(2).padStart(5)}    ${f.closure_a.toFixed(2).padStart(5)} ${f.closure_w.toFixed(2).padStart(5)}`)
}

// Stats over all circles (whole flight, not just T1)
const allFits = []
for (const seg of track.thermals) {
  const aa = seg[0], bb = seg[1], mm = bb-aa+1
  const ar = new Float64Array(mm)
  for (let k = 1; k < mm; k++) {
    const dt = track.t[aa+k]-track.t[aa+k-1]
    if (dt > 0) ar[k] = wrapPi(th[aa+k]-th[aa+k-1])/dt
  }
  let h = 0, s = 0
  while (h < mm - 9) {
    if (s > 0) {h += s; s = 0; continue}
    let cum = 0, n2 = 0
    for (let k = h+1; k < mm; k++) {
      cum += wrapPi(th[aa+k]-th[aa+k-1])
      n2 = k-h+1
      if (Math.abs(cum) > FULL) break
    }
    if (Math.abs(cum) <= FULL) break
    if (n2 < 9) {h++; continue}
    let sR = 0
    for (let k = 1; k < n2; k++) sR += ar[h+k]
    const mR = sR/(n2-1)
    if (Math.abs(mR) < 1e-6) {h++; continue}
    let mD = 0
    for (let k = 1; k < n2; k++) {
      const d = Math.abs(ar[h+k] - mR)
      if (d > mD) mD = d
    }
    if (mD/Math.abs(mR) >= 1) {h++; continue}
    const da = (track.t[aa+h+n2-1]-track.t[aa+h])/(n2-1)
    if (da <= 0 || da > 2) {h++; continue}
    let mS = 0
    for (let k = 1; k < n2; k++) {
      const dt = track.t[aa+h+k]-track.t[aa+h+k-1]
      if (dt > mS) mS = dt
    }
    if (mS > 3) {h++; continue}
    const xs = new Float64Array(n2), ys = new Float64Array(n2), hs = new Float64Array(n2), ts = new Float64Array(n2)
    for (let k = 0; k < n2; k++) {
      xs[k] = gx[aa+h+k]; ys[k] = gy[aa+h+k]; hs[k] = th[aa+h+k]; ts[k] = track.t[aa+h+k]
    }
    const v = vfit(xs, ys)
    const c = cosfit(xs, ys, hs)
    const cp = cosfitPrior(xs, ys, hs, 11, 1, 0.5)
    const cl = closure(xs, ys, ts)
    if (v && c && cp && cl) allFits.push({v: v.airspeed, c: c.airspeed, cp: cp.airspeed, cl: cl.airspeed,
                                          vw: Math.hypot(v.wx,v.wy), cw: Math.hypot(c.wx,c.wy),
                                          cpw: Math.hypot(cp.wx,cp.wy), clw: Math.hypot(cl.wx,cl.wy)})
    s = (n2>>2)||1
    h++
  }
}

const stats = arr => {
  const sorted = [...arr].sort((a,b)=>a-b)
  const n = sorted.length
  const median = n%2 ? sorted[n>>1] : 0.5*(sorted[(n>>1)-1]+sorted[n>>1])
  let mean = 0
  for (const v of sorted) mean += v
  mean /= n
  let variance = 0
  for (const v of sorted) variance += (v-mean)*(v-mean)
  const std = Math.sqrt(variance/n)
  return {n, mean, median, std, min: sorted[0], max: sorted[n-1], p10: sorted[Math.floor(n*0.1)], p90: sorted[Math.floor(n*0.9)]}
}

console.log(`\nWhole-flight airspeed stats (${allFits.length} circles):`)
const sV = stats(allFits.map(f => f.v))
const sC = stats(allFits.map(f => f.c))
const sCp = stats(allFits.map(f => f.cp))
const sCl = stats(allFits.map(f => f.cl))
console.log(`vfit:    mean=${sV.mean.toFixed(2)} median=${sV.median.toFixed(2)} std=${sV.std.toFixed(2)} min=${sV.min.toFixed(2)} max=${sV.max.toFixed(2)} [p10..p90]=${sV.p10.toFixed(2)}..${sV.p90.toFixed(2)}`)
console.log(`cosfit:  mean=${sC.mean.toFixed(2)} median=${sC.median.toFixed(2)} std=${sC.std.toFixed(2)} min=${sC.min.toFixed(2)} max=${sC.max.toFixed(2)} [p10..p90]=${sC.p10.toFixed(2)}..${sC.p90.toFixed(2)}`)
console.log(`cprior:  mean=${sCp.mean.toFixed(2)} median=${sCp.median.toFixed(2)} std=${sCp.std.toFixed(2)} min=${sCp.min.toFixed(2)} max=${sCp.max.toFixed(2)} [p10..p90]=${sCp.p10.toFixed(2)}..${sCp.p90.toFixed(2)}`)
console.log(`closure: mean=${sCl.mean.toFixed(2)} median=${sCl.median.toFixed(2)} std=${sCl.std.toFixed(2)} min=${sCl.min.toFixed(2)} max=${sCl.max.toFixed(2)} [p10..p90]=${sCl.p10.toFixed(2)}..${sCl.p90.toFixed(2)}`)

console.log(`\nWhole-flight wind |w| stats:`)
const sVw = stats(allFits.map(f => f.vw))
const sCw = stats(allFits.map(f => f.cw))
const sCpw = stats(allFits.map(f => f.cpw))
console.log(`vfit:    median=${sVw.median.toFixed(2)} std=${sVw.std.toFixed(2)} max=${sVw.max.toFixed(2)}`)
console.log(`cosfit:  median=${sCw.median.toFixed(2)} std=${sCw.std.toFixed(2)} max=${sCw.max.toFixed(2)}`)
console.log(`cprior:  median=${sCpw.median.toFixed(2)} std=${sCpw.std.toFixed(2)} max=${sCpw.max.toFixed(2)}`)

// Differences cosfit vs cprior on per-circle wind magnitude
let maxDw = 0, sumAbsDw = 0
for (const f of allFits) {
  const d = Math.abs(f.cpw - f.cw)
  sumAbsDw += d
  if (d > maxDw) maxDw = d
}
console.log(`\ncosfit -> cprior wind magnitude change: max=${maxDw.toFixed(2)} m/s, mean|Δ|=${(sumAbsDw/allFits.length).toFixed(3)} m/s`)
