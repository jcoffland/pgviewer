import {readFileSync} from 'fs'
import IGCParser from 'igc-parser'
import {trackFromParsed} from '../src/igc/parser.js'
import {fitCirclesInSegment} from '../src/igc/circlingWind.js'

const text = readFileSync('/mnt/user-data/uploads/2026-04-26-XCT-JCO-01.igc', 'utf8')
const parsed = IGCParser.parse(text, {lenient: true})
const track = trackFromParsed(parsed, 'JCO')

const R = 6371000
const n = track.lat.length
const lat0 = track.lat[n>>1]
const cosLat = Math.cos(lat0)
const gx = new Float64Array(n), gy = new Float64Array(n), th = new Float64Array(n)
for (let i = 0; i < n; i++) {
  const ip = i>0?i-1:i, iN = i<n-1?i+1:i
  const dt = track.t[iN]-track.t[ip]
  if (dt<=0) continue
  gx[i] = (track.lon[iN]-track.lon[ip])*cosLat*R/dt
  gy[i] = (track.lat[iN]-track.lat[ip])*R/dt
  th[i] = Math.atan2(gx[i],gy[i])
}

const seg = track.thermals[0]
const fits = fitCirclesInSegment(seg[0], seg[1], track.t, track.ele, gx, gy, th)

console.log(`T1 circles: ${fits.length}`)
console.log(`tCenter   alt    wx    wy    |w|   q   tFromStart`)
const tStart = fits[0].tCenter
for (const f of fits) {
  console.log(`${f.tCenter}  ${f.alt}m  ${f.wx.toFixed(2).padStart(5)}  ${f.wy.toFixed(2).padStart(5)}  ${Math.hypot(f.wx,f.wy).toFixed(2)}  ${f.quality}  +${(f.tCenter-tStart).toFixed(0)}s`)
}
