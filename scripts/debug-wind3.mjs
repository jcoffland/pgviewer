import {readFileSync} from 'fs'
import IGCParser from 'igc-parser'
import {trackFromParsed} from '../src/igc/parser.js'
import {fitCirclesInSegment} from '../src/igc/circlingWind.js'

const text = readFileSync('/mnt/user-data/uploads/2026-04-26-XCT-JCO-01.igc', 'utf8')
const parsed = IGCParser.parse(text, {lenient: true})
const track = trackFromParsed(parsed, 'JCO')

// Re-derive ground velocity and heading the same way windModel.js does.
const R_EARTH = 6371000
const n = track.lat.length
const lat0 = track.lat[n >> 1]
const cosLat0 = Math.cos(lat0)
const gx = new Float64Array(n)
const gy = new Float64Array(n)
const trackHd = new Float64Array(n)
for (let i = 0; i < n; i++) {
  const iPrev = 0 < i ? i - 1 : i
  const iNext = i < n - 1 ? i + 1 : i
  const dt = track.t[iNext] - track.t[iPrev]
  if (dt <= 0) continue
  const dx = (track.lon[iNext] - track.lon[iPrev]) * cosLat0 * R_EARTH / dt
  const dy = (track.lat[iNext] - track.lat[iPrev]) * R_EARTH / dt
  gx[i] = dx; gy[i] = dy
  trackHd[i] = Math.atan2(dx, dy)
}

let sIdx = 0
for (const seg of track.thermals) {
  sIdx++
  if (sIdx != 1) continue
  const fits = fitCirclesInSegment(seg[0], seg[1], track.t, track.ele, gx, gy, trackHd)
  console.log(`T${sIdx} [${seg[0]}..${seg[1]}] (${seg[1]-seg[0]+1} fixes): ${fits.length} circles`)
  for (const f of fits)
    console.log(`  t=${f.tCenter.toFixed(0)} alt=${f.alt} (wx,wy)=(${f.wx.toFixed(2)},${f.wy.toFixed(2)}) |w|=${Math.hypot(f.wx,f.wy).toFixed(2)} q=${f.quality}`)

  // Manually walk the heading, see where 360° hits
  let cum = 0
  console.log(`\nManual walk:`)
  for (let k = 1; k < seg[1] - seg[0] + 1 && k < 200; k++) {
    const dT = trackHd[seg[0] + k] - trackHd[seg[0] + k - 1]
    let d = dT
    while (d > Math.PI) d -= 2*Math.PI
    while (d <= -Math.PI) d += 2*Math.PI
    cum += d
    if (k % 5 == 0 || Math.abs(cum) > 6.28)
      console.log(`  k=${k} cum=${(cum*180/Math.PI).toFixed(1)}°`)
    if (Math.abs(cum) > 2 * Math.PI) break
  }
}
