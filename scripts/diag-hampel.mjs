// Apply hampel filter to cosfit and mean measurements; show whether
// T22's measurement survives for each.

import {readFileSync} from 'fs'
import IGCParser       from 'igc-parser'
import {Track}                        from '../src/igc/track.js'
import {Coord}                        from '../src/igc/coord.js'
import {fitCirclesInSegmentCosfit}    from '../src/igc/cosfitWind.js'
import {fitCirclesInSegmentMean}      from '../src/igc/meanWind.js'

const HAMPEL_HALF    = 4
const HAMPEL_K       = 3
const HAMPEL_MIN     = 4
const HAMPEL_MAD_MIN = 0.1

const median = (arr, len) => {
  const copy = arr.slice(0, len).sort((p, q) => p - q)
  const mid = len >> 1
  return len % 2 ? copy[mid] : 0.5 * (copy[mid - 1] + copy[mid])
}

const path   = process.argv[2]
const text   = readFileSync(path, 'utf8')
const parsed = IGCParser.parse(text, {lenient: true})
const fixes  = parsed.fixes
const elev = fixes.map(f =>
  Number.isFinite(f.pressureAltitude) ? f.pressureAltitude : f.gpsAltitude || 0)
const full = fixes.map((f, i) =>
  Coord.deg(f.latitude, f.longitude, elev[i], new Date(f.timestamp)))
const filtered = Track._filter(full)
const track    = new Track(filtered, {filename: 'GXX'})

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
  if (dt <= 0) continue
  gx[i] = (lon[iNext] - lon[iPrev]) * cosLat0 * RE / dt
  gy[i] = (lat[iNext] - lat[iPrev]) * RE / dt
  trackHd[i] = Math.atan2(gx[i], gy[i])
}

const collect = (estimator) => {
  const all = []
  for (let s = 0; s < track.thermals.length; s++) {
    const [a, b] = track.thermals[s]
    for (const f of estimator(a, b, t, track.ele, gx, gy, trackHd))
      all.push({...f, segIdx: s})
  }
  return all
}

const cosfitFits = collect(fitCirclesInSegmentCosfit)
const meanFits   = collect(fitCirclesInSegmentMean)

// Find each algo's T22 measurement (there's exactly one each per
// our earlier check).
const cosT22 = cosfitFits.findIndex(f => f.segIdx == 21)
const meanT22 = meanFits.findIndex(f => f.segIdx == 21)
console.log(`cosfit measurements: ${cosfitFits.length}, T22 at index ${cosT22}`)
console.log(`mean   measurements: ${meanFits.length}, T22 at index ${meanT22}`)
console.log()

const hampelDecide = (fits, idx) => {
  if (fits.length < HAMPEL_MIN) return {keep: true, reason: 'fewer than HAMPEL_MIN total'}
  const lo = Math.max(0, idx - HAMPEL_HALF)
  const hi = Math.min(fits.length - 1, idx + HAMPEL_HALF)
  const dxBuf = [], dyBuf = []
  for (let j = lo; j <= hi; j++) {
    if (j == idx) continue
    dxBuf.push(fits[j].wx)
    dyBuf.push(fits[j].wy)
  }
  if (dxBuf.length < HAMPEL_MIN)
    return {keep: true, reason: 'fewer than HAMPEL_MIN neighbors'}
  const medX = median(dxBuf, dxBuf.length)
  const medY = median(dyBuf, dyBuf.length)
  const distBuf = dxBuf.map((x, k) => Math.hypot(x - medX, dyBuf[k] - medY))
  const mad = Math.max(HAMPEL_MAD_MIN, median(distBuf, distBuf.length))
  const dev = Math.hypot(fits[idx].wx - medX, fits[idx].wy - medY)
  return {keep: dev <= HAMPEL_K * mad, dev, mad, threshold: HAMPEL_K * mad,
          medX, medY, neighbors: dxBuf.map((x, k) => ({wx: x, wy: dyBuf[k], dist: distBuf[k]}))}
}

const cosDecide = hampelDecide(cosfitFits, cosT22)
const meanDecide = hampelDecide(meanFits, meanT22)

console.log('=== COSFIT T22 hampel decision ===')
console.log(`  measurement: wx=${cosfitFits[cosT22].wx.toFixed(2)}, wy=${cosfitFits[cosT22].wy.toFixed(2)}`)
console.log(`  neighbors (8 closest by index, value-only):`)
for (const nb of cosDecide.neighbors)
  console.log(`    wx=${nb.wx.toFixed(2)} wy=${nb.wy.toFixed(2)} dist=${nb.dist.toFixed(2)}`)
console.log(`  median: wx=${cosDecide.medX.toFixed(2)} wy=${cosDecide.medY.toFixed(2)}`)
console.log(`  MAD:    ${cosDecide.mad.toFixed(2)}`)
console.log(`  dev:    ${cosDecide.dev.toFixed(2)}`)
console.log(`  threshold (K*MAD with K=${HAMPEL_K}): ${cosDecide.threshold.toFixed(2)}`)
console.log(`  KEEP: ${cosDecide.keep}`)
console.log()
console.log('=== MEAN T22 hampel decision ===')
console.log(`  measurement: wx=${meanFits[meanT22].wx.toFixed(2)}, wy=${meanFits[meanT22].wy.toFixed(2)}`)
console.log(`  neighbors (8 closest by index, value-only):`)
for (const nb of meanDecide.neighbors)
  console.log(`    wx=${nb.wx.toFixed(2)} wy=${nb.wy.toFixed(2)} dist=${nb.dist.toFixed(2)}`)
console.log(`  median: wx=${meanDecide.medX.toFixed(2)} wy=${meanDecide.medY.toFixed(2)}`)
console.log(`  MAD:    ${meanDecide.mad.toFixed(2)}`)
console.log(`  dev:    ${meanDecide.dev.toFixed(2)}`)
console.log(`  threshold: ${meanDecide.threshold.toFixed(2)}`)
console.log(`  KEEP: ${meanDecide.keep}`)
