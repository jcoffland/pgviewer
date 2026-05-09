// Reproduce parser.js exactly EXCEPT skip the final track.decimate() call,
// so we see the full-resolution data that estimateWind actually saw.

import {readFileSync} from 'fs'
import IGCParser       from 'igc-parser'
import {Track}                        from '../src/igc/track.js'
import {Coord}                        from '../src/igc/coord.js'
import {estimateWind}                 from '../src/igc/windModel.js'
import {fitCirclesInSegmentCosfit}    from '../src/igc/cosfitWind.js'
import {fitCirclesInSegmentMean}      from '../src/igc/meanWind.js'

const path   = process.argv[2]
const text   = readFileSync(path, 'utf8')
const parsed = IGCParser.parse(text, {lenient: true})
const fixes  = parsed.fixes

// Mirror parser.js fuseAltitudes (raw GPS, prefer pressure when present
// — same idea, simplified for diagnostic).
const elev = fixes.map(f =>
  Number.isFinite(f.pressureAltitude) ? f.pressureAltitude : f.gpsAltitude || 0)
const full = fixes.map((f, i) =>
  Coord.deg(f.latitude, f.longitude, elev[i], new Date(f.timestamp)))

const filtered = Track._filter(full)
const track    = new Track(filtered, {filename: 'GXX'})

console.log(`Full-res track: ${track.lat.length} fixes, ${track.thermals.length} thermals`)
const seg22 = track.thermals[21]
const [a22, b22] = seg22
console.log(`T22 (full-res): fixes [${a22}, ${b22}], time [${track.t[a22]}, ${track.t[b22]}], alt [${track.ele[a22].toFixed(0)}, ${track.ele[b22].toFixed(0)}]m`)
console.log()

estimateWind(track, ['cosfit', 'mean'])

const cm = track.windModels.find(w => w.name == 'cosfit')
const me = track.windModels.find(w => w.name == 'mean')
let cn = 0, mn = 0
for (let i = a22; i <= b22; i++) {
  if (Number.isFinite(cm.windX[i])) cn++
  if (Number.isFinite(me.windX[i])) mn++
}
const m = b22 - a22 + 1
console.log(`Full-res T22 windX coverage: cosfit ${cn}/${m} = ${(100*cn/m).toFixed(0)}%   mean ${mn}/${m} = ${(100*mn/m).toFixed(0)}%`)
console.log()

const RE = 6371000
const lat0    = track.lat[track.lat.length >> 1]
const cosLat0 = Math.cos(lat0)
const gx      = new Float64Array(track.lat.length)
const gy      = new Float64Array(track.lat.length)
const trackHd = new Float64Array(track.lat.length)
const lat = track.lat, lon = track.lon, t = track.t, n = track.lat.length
for (let i = 0; i < n; i++) {
  const iPrev = 0 < i     ? i - 1 : i
  const iNext = i < n - 1 ? i + 1 : i
  const dt = t[iNext] - t[iPrev]
  if (dt <= 0) {gx[i] = 0; gy[i] = 0; trackHd[i] = 0; continue}
  gx[i] = (lon[iNext] - lon[iPrev]) * cosLat0 * RE / dt
  gy[i] = (lat[iNext] - lat[iPrev]) * RE / dt
  trackHd[i] = Math.atan2(gx[i], gy[i])
}

const cosfitFits = [], meanFits = []
for (let s = 0; s < track.thermals.length; s++) {
  const [a, b] = track.thermals[s]
  for (const f of fitCirclesInSegmentCosfit(a, b, t, track.ele, gx, gy, trackHd))
    cosfitFits.push({...f, segIdx: s})
  for (const f of fitCirclesInSegmentMean(a, b, t, track.ele, gx, gy, trackHd))
    meanFits.push({...f, segIdx: s})
}
console.log(`Total measurements: cosfit ${cosfitFits.length}, mean ${meanFits.length}`)

const tT22Mid = (t[a22] + t[b22]) / 2
const altT22Mid = track.ele[(a22 + b22) >> 1]
console.log()
console.log(`T22 mid: t=${tT22Mid}, alt=${altT22Mid.toFixed(0)}m`)
console.log()
console.log('Cosfit measurements within (300s, 1000m) of T22 mid:')
for (const f of cosfitFits) {
  if (Math.abs(f.tCenter - tT22Mid) < 300 && Math.abs(f.alt - altT22Mid) < 1000)
    console.log(`  T${f.segIdx + 1} Δt=${(f.tCenter - tT22Mid).toFixed(0)}s Δa=${(f.alt - altT22Mid).toFixed(0)}m wx=${f.wx.toFixed(2)} wy=${f.wy.toFixed(2)} q=${f.quality}`)
}
console.log()
console.log('Mean measurements within (300s, 1000m) of T22 mid:')
for (const f of meanFits) {
  if (Math.abs(f.tCenter - tT22Mid) < 300 && Math.abs(f.alt - altT22Mid) < 1000)
    console.log(`  T${f.segIdx + 1} Δt=${(f.tCenter - tT22Mid).toFixed(0)}s Δa=${(f.alt - altT22Mid).toFixed(0)}m wx=${f.wx.toFixed(2)} wy=${f.wy.toFixed(2)} q=${f.quality}`)
}

console.log()
console.log('Per-thermal raw measurement counts (full-res):')
console.log('  T#   cosfit  mean')
for (let s = 0; s < track.thermals.length; s++) {
  const cn2 = cosfitFits.filter(f => f.segIdx == s).length
  const mn2 = meanFits.filter(f => f.segIdx == s).length
  if (cn2 != mn2 || s == 21)
    console.log(`  ${(s+1).toString().padEnd(4)} ${cn2.toString().padStart(3)}     ${mn2.toString().padStart(3)}${s == 21 ? '   <- T22' : ''}`)
}
