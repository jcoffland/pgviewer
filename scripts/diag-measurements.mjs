// Run cosfit and mean per-thermal, count actual measurements produced,
// and show their (time, alt) so we can see why mean's WindStore reaches
// T22 but cosfit's doesn't.

import {readFileSync} from 'fs'
import IGCParser       from 'igc-parser'
import {trackFromParsed}              from '../src/igc/parser.js'
import {fitCirclesInSegmentCosfit}    from '../src/igc/cosfitWind.js'
import {fitCirclesInSegmentMean}      from '../src/igc/meanWind.js'

const path = process.argv[2]
const text = readFileSync(path, 'utf8')
const tr   = trackFromParsed(IGCParser.parse(text, {lenient: true}),
                              path.split('/').pop().replace(/\.igc$/i, ''))

const RE = 6371000
const lat0    = tr.lat[tr.lat.length >> 1]
const cosLat0 = Math.cos(lat0)
const gx      = new Float64Array(tr.lat.length)
const gy      = new Float64Array(tr.lat.length)
const trackHd = new Float64Array(tr.lat.length)
for (let i = 0; i < tr.lat.length - 1; i++) {
  const dt = tr.t[i + 1] - tr.t[i]
  if (dt <= 0) continue
  gx[i] = (tr.lon[i + 1] - tr.lon[i]) * cosLat0 * RE / dt
  gy[i] = (tr.lat[i + 1] - tr.lat[i])             * RE / dt
  trackHd[i] = Math.atan2(gx[i], gy[i])
}
gx[tr.lat.length - 1]      = gx[tr.lat.length - 2]
gy[tr.lat.length - 1]      = gy[tr.lat.length - 2]
trackHd[tr.lat.length - 1] = trackHd[tr.lat.length - 2]

const t = tr.t, ele = tr.ele
const [a22, b22] = tr.thermals[21]
const tT22Start = t[a22], tT22End = t[b22]
const altT22Mid = ele[(a22 + b22) >> 1]

const cosfitFits = [], meanFits = []
console.log('Per-thermal raw measurement counts (before Hampel filter):')
console.log('  T#   cosfitFits  meanFits')
for (let s = 0; s < tr.thermals.length; s++) {
  const [a, b] = tr.thermals[s]
  const cf = fitCirclesInSegmentCosfit(a, b, t, ele, gx, gy, trackHd)
  const mf = fitCirclesInSegmentMean(a, b, t, ele, gx, gy, trackHd)
  cosfitFits.push(...cf.map(f => ({...f, segIdx: s})))
  meanFits.push(...mf.map(f => ({...f, segIdx: s})))
  console.log(`  ${(s + 1).toString().padEnd(4)} ${cf.length.toString().padStart(4)}        ${mf.length.toString().padStart(4)}`)
}
console.log(`Total: cosfit ${cosfitFits.length} fits, mean ${meanFits.length} fits`)
console.log()

// For each measurement, time/alt distance to T22's middle. Filter those
// within (300s, 1000m) of T22's start, mid, end — these are the ones
// that could affect T22 lookup.
console.log('Measurements within (300s, 1000m) of T22 start time:')
console.log('  algo    segT  tDiff(s)  altDiff(m)  wx,wy   quality')
for (const f of cosfitFits) {
  const dt = Math.abs(f.tCenter - tT22Start)
  const da = Math.abs(f.alt - altT22Mid)
  if (dt < 300 && da < 1000)
    console.log(`  cosfit  T${f.segIdx + 1}    ${dt.toFixed(0).padStart(5)}     ${da.toFixed(0).padStart(5)}      ${f.wx.toFixed(2)},${f.wy.toFixed(2)}  q=${f.quality}`)
}
for (const f of meanFits) {
  const dt = Math.abs(f.tCenter - tT22Start)
  const da = Math.abs(f.alt - altT22Mid)
  if (dt < 300 && da < 1000)
    console.log(`  mean    T${f.segIdx + 1}    ${dt.toFixed(0).padStart(5)}     ${da.toFixed(0).padStart(5)}      ${f.wx.toFixed(2)},${f.wy.toFixed(2)}  q=${f.quality}`)
}
console.log()
console.log('Measurements within (300s, 1000m) of T22 END time:')
for (const f of cosfitFits) {
  const dt = Math.abs(f.tCenter - tT22End)
  const da = Math.abs(f.alt - altT22Mid)
  if (dt < 300 && da < 1000)
    console.log(`  cosfit  T${f.segIdx + 1}    ${dt.toFixed(0).padStart(5)}     ${da.toFixed(0).padStart(5)}      ${f.wx.toFixed(2)},${f.wy.toFixed(2)}  q=${f.quality}`)
}
for (const f of meanFits) {
  const dt = Math.abs(f.tCenter - tT22End)
  const da = Math.abs(f.alt - altT22Mid)
  if (dt < 300 && da < 1000)
    console.log(`  mean    T${f.segIdx + 1}    ${dt.toFixed(0).padStart(5)}     ${da.toFixed(0).padStart(5)}      ${f.wx.toFixed(2)},${f.wy.toFixed(2)}  q=${f.quality}`)
}
