// Dump every mean measurement and check by hand which can reach T22.

import {readFileSync} from 'fs'
import IGCParser       from 'igc-parser'
import {trackFromParsed}              from '../src/igc/parser.js'
import {fitCirclesInSegmentMean}      from '../src/igc/meanWind.js'

const path = process.argv[2]
const text = readFileSync(path, 'utf8')
const tr   = trackFromParsed(IGCParser.parse(text, {lenient: true}),
                              path.split('/').pop().replace(/\.igc$/i, ''))

// Use production's centered-difference computeGroundVelocity.
const RE = 6371000
const lat0    = tr.lat[tr.lat.length >> 1]
const cosLat0 = Math.cos(lat0)
const gx      = new Float64Array(tr.lat.length)
const gy      = new Float64Array(tr.lat.length)
const trackHd = new Float64Array(tr.lat.length)
const lat = tr.lat, lon = tr.lon, t = tr.t, n = tr.lat.length
for (let i = 0; i < n; i++) {
  const iPrev = 0 < i     ? i - 1 : i
  const iNext = i < n - 1 ? i + 1 : i
  const dt = t[iNext] - t[iPrev]
  if (dt <= 0) {gx[i] = 0; gy[i] = 0; trackHd[i] = 0; continue}
  gx[i] = (lon[iNext] - lon[iPrev]) * cosLat0 * RE / dt
  gy[i] = (lat[iNext] - lat[iPrev]) * RE / dt
  trackHd[i] = Math.atan2(gx[i], gy[i])
}

// Collect all mean measurements.
const all = []
for (let s = 0; s < tr.thermals.length; s++) {
  const [a, b] = tr.thermals[s]
  for (const f of fitCirclesInSegmentMean(a, b, t, tr.ele, gx, gy, trackHd))
    all.push({...f, segIdx: s})
}
console.log(`Total mean measurements: ${all.length}`)

const [a22, b22] = tr.thermals[21]
const tT22Start = t[a22], tT22End = t[b22]
const altMid = tr.ele[(a22 + b22) >> 1]
console.log(`T22: time [${tT22Start}, ${tT22End}], altMid=${altMid.toFixed(0)}m`)
console.log()

console.log('All measurements (sorted by time):')
console.log('  i   segT  tCenter      Δt(T22start,end,mid)   alt    Δalt(mid)  wx,wy')
all.sort((p, q) => p.tCenter - q.tCenter)
for (let i = 0; i < all.length; i++) {
  const m = all[i]
  const dtStart = m.tCenter - tT22Start
  const dtEnd   = m.tCenter - tT22End
  const tT22Mid = (tT22Start + tT22End) / 2
  const dtMid   = m.tCenter - tT22Mid
  const da      = m.alt - altMid
  const inRange = Math.abs(dtMid) < 300 && Math.abs(da) < 1000
  const flag = inRange ? ' *' : ''
  console.log(`  ${i.toString().padStart(3)} T${(m.segIdx + 1).toString().padEnd(3)} ${m.tCenter.toFixed(0)}  ${
    `${dtStart.toFixed(0)},${dtEnd.toFixed(0)},${dtMid.toFixed(0)}`.padEnd(20)} ${m.alt.toFixed(0).padStart(5)}m  ${
    da.toFixed(0).padStart(6)}m  ${m.wx.toFixed(2)},${m.wy.toFixed(2)}${flag}`)
}
