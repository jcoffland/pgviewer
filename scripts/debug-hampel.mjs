import {readFileSync} from 'fs'
import IGCParser from 'igc-parser'
import {trackFromParsed} from '../src/igc/parser.js'
import {fitCirclesInSegment} from '../src/igc/circlingWind.js'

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
const fits = []
for (const seg of track.thermals)
  for (const f of fitCirclesInSegment(seg[0], seg[1], track.t, track.ele, gx, gy, th))
    fits.push(f)
console.log(`Total raw circles: ${fits.length}`)

// Replicate Hampel
const HALF=4, K=3, MIN_=4, MAD_MIN=0.1
const median = (a, len) => {
  const c = a.slice(0,len); c.sort((p,q)=>p-q)
  const m = len>>1
  return len%2 ? c[m] : 0.5*(c[m-1]+c[m])
}
const dxBuf = new Float64Array(2*HALF), dyBuf = new Float64Array(2*HALF), distBuf = new Float64Array(2*HALF)
const survivors = []
const rejected = []
for (let i = 0; i < fits.length; i++) {
  const lo = Math.max(0, i-HALF), hi = Math.min(fits.length-1, i+HALF)
  let m = 0
  for (let j = lo; j <= hi; j++) { if (j == i) continue; dxBuf[m] = fits[j].wx; dyBuf[m] = fits[j].wy; m++ }
  if (m < MIN_) {survivors.push(fits[i]); continue}
  const medX = median(dxBuf, m), medY = median(dyBuf, m)
  for (let k = 0; k < m; k++) distBuf[k] = Math.hypot(dxBuf[k]-medX, dyBuf[k]-medY)
  const mad = Math.max(MAD_MIN, median(distBuf, m))
  const dev = Math.hypot(fits[i].wx-medX, fits[i].wy-medY)
  if (dev <= K*mad) survivors.push(fits[i])
  else rejected.push({...fits[i], dev, mad, medX, medY})
}
console.log(`After Hampel: ${survivors.length} (rejected ${rejected.length})`)

console.log(`\nRejected:`)
for (const r of rejected.slice(0, 30)) {
  console.log(`  t=${r.tCenter.toFixed(0)} alt=${r.alt}m wx=${r.wx.toFixed(2)} wy=${r.wy.toFixed(2)} medX=${r.medX.toFixed(2)} medY=${r.medY.toFixed(2)} dev=${r.dev.toFixed(2)} mad=${r.mad.toFixed(2)}`)
}

// Now look specifically at T1's circles before/after
console.log(`\nT1 (segment 0) survivors near top of thermal (alt > 2700):`)
const seg = track.thermals[0]
const tStart = track.t[seg[0]], tEnd = track.t[seg[1]]
for (const s of survivors) {
  if (s.tCenter < tStart || s.tCenter > tEnd) continue
  if (s.alt < 2700) continue
  console.log(`  t=${(s.tCenter-tStart).toFixed(0)}s alt=${s.alt}m wx=${s.wx.toFixed(2)} wy=${s.wy.toFixed(2)} q=${s.quality}`)
}
