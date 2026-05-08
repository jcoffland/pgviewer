// Print which circles in the store contribute most to wind at fix 668 of T1.
import {readFileSync} from 'fs'
import IGCParser from 'igc-parser'
import {trackFromParsed} from '../src/igc/parser.js'
import {fitCirclesInSegment} from '../src/igc/circlingWind.js'

const text = readFileSync('/mnt/user-data/uploads/2026-04-26-XCT-JCO-01.igc', 'utf8')
const parsed = IGCParser.parse(text, {lenient: true})
const track = trackFromParsed(parsed, 'JCO')

// Recompute ground velocity / heading.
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

// Collect ALL circles from ALL thermals (what the store has).
const allCircles = []
for (const seg of track.thermals) {
  const fits = fitCirclesInSegment(seg[0], seg[1], track.t, track.ele, gx, gy, trackHd)
  for (const f of fits) allCircles.push(f)
}
console.log(`Total circles in store: ${allCircles.length}`)

// What does fix 668 see?
const fixI = 668
const tQ = track.t[fixI], altQ = track.ele[fixI]
console.log(`\nFix ${fixI}: t=${tQ}, alt=${altQ}, windX=${track.windX[fixI]?.toFixed(2)} windY=${track.windY[fixI]?.toFixed(2)}\n`)

const TIME_RANGE = 300
const ALT_RANGE  = 1000
const K = 0.0025

const contribs = []
for (const m of allCircles) {
  const tdiff = Math.abs(tQ - m.tCenter) / TIME_RANGE
  if (1 <= tdiff) continue
  const adiff = Math.abs(altQ - m.alt) / ALT_RANGE
  if (1 <= adiff) continue
  const qq = Math.min(5, m.quality) * 100 / 5
  const aa = ((2 / (adiff*adiff + 1)) - 1) * 100
  const tt = K * (1 - tdiff) / (tdiff*tdiff + K) * 200
  const w = qq * aa * tt
  contribs.push({m, w, tdiff, adiff})
}
contribs.sort((a, b) => b.w - a.w)
console.log(`Top contributing circles:`)
console.log(`  rank   t-diff  alt-diff  q  weight   wx     wy   |w|`)
for (let i = 0; i < Math.min(10, contribs.length); i++) {
  const c = contribs[i]
  const m = c.m
  const dt = (m.tCenter - tQ).toFixed(0)
  const da = (m.alt - altQ).toFixed(0)
  console.log(`  ${i.toString().padStart(2)}  ${dt.padStart(7)}s  ${da.padStart(7)}m  ${m.quality}  ${c.w.toFixed(0).padStart(7)}  ${m.wx.toFixed(2).padStart(5)}  ${m.wy.toFixed(2).padStart(5)}  ${Math.hypot(m.wx, m.wy).toFixed(2)}`)
}
console.log(`\nTotal contributors: ${contribs.length}`)
let sumW = 0
for (const c of contribs) sumW += c.w
console.log(`Top 10 weight share: ${contribs.slice(0, 10).reduce((s, c) => s + c.w, 0) / sumW * 100 | 0}%`)
