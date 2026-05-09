// Trace WindStore population + lookup at T22 explicitly. Print the
// actual measurement set and the lookup result at a few T22 fixes.

import {readFileSync} from 'fs'
import IGCParser       from 'igc-parser'
import {trackFromParsed}              from '../src/igc/parser.js'
import {fitCirclesInSegmentCosfit}    from '../src/igc/cosfitWind.js'
import {fitCirclesInSegmentMean}      from '../src/igc/meanWind.js'
import {WindStore}                    from '../src/igc/windStore.js'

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

// Diagnose T22 fix timing: actual sample interval.
const [a22, b22] = tr.thermals[21]
console.log(`T22: fixes [${a22}, ${b22}]`)
console.log(`  t[${a22}]=${t[a22]}, t[${b22}]=${t[b22]}, span ${(t[b22] - t[a22]).toFixed(0)}s`)
console.log(`  fix interval avg: ${((t[b22] - t[a22]) / (b22 - a22)).toFixed(2)} s/fix`)
console.log()

// Build WindStores for both algos using only thermal-segment fits.
const cosStore = new WindStore()
const meanStore = new WindStore()
let cosCount = 0, meanCount = 0
for (const [a, b] of tr.thermals) {
  for (const f of fitCirclesInSegmentCosfit(a, b, t, ele, gx, gy, trackHd)) {
    cosStore.add(f.tCenter, f.alt, f.wx, f.wy, f.quality)
    cosCount++
  }
  for (const f of fitCirclesInSegmentMean(a, b, t, ele, gx, gy, trackHd)) {
    meanStore.add(f.tCenter, f.alt, f.wx, f.wy, f.quality)
    meanCount++
  }
}
console.log(`Stored: cosfit ${cosCount}, mean ${meanCount}`)
console.log()

// All measurements: (tCenter, alt, wx, wy, q) sorted by time.
const formatMeas = list => list.slice().sort((p, q) => p.t - q.t).map(m =>
  `t=${m.t.toFixed(0)} alt=${m.alt.toFixed(0)} wx=${m.wx.toFixed(2)} wy=${m.wy.toFixed(2)} q=${m.quality}`)

console.log('Cosfit measurements within ±600s of T22 (both ends, span 468s):')
const t22Mid = (t[a22] + t[b22]) / 2
for (const m of cosStore.list)
  if (Math.abs(m.t - t22Mid) < 600 + 234)
    console.log(`  ${formatMeas([m])[0]}  Δt(midT22)=${(m.t - t22Mid).toFixed(0)}s`)

console.log()
console.log('Mean measurements within ±600s of T22:')
for (const m of meanStore.list)
  if (Math.abs(m.t - t22Mid) < 600 + 234)
    console.log(`  ${formatMeas([m])[0]}  Δt(midT22)=${(m.t - t22Mid).toFixed(0)}s`)

console.log()
// Sample lookups at start, mid, end of T22.
const lookups = [a22, (a22 + b22) >> 1, b22]
console.log('WindStore lookups at T22 sample fixes:')
console.log('  fix#   t            alt   cosfit             mean')
for (const i of lookups) {
  const cr = cosStore.getWind(t[i], ele[i])
  const mr = meanStore.getWind(t[i], ele[i])
  console.log(`  ${i.toString().padEnd(6)} ${t[i].toFixed(0)}   ${ele[i].toFixed(0)}m  ${
    cr.found ? `wx=${cr.wx.toFixed(2)} wy=${cr.wy.toFixed(2)}` : 'NOT FOUND'}  ${
    mr.found ? `wx=${mr.wx.toFixed(2)} wy=${mr.wy.toFixed(2)}` : 'NOT FOUND'}`)
}
