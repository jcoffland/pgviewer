// Per-gate rejection counts for cosfit and mean on the full-resolution
// track. Reproduces the outer-loop walk and the per-circle fit gates.

import {readFileSync} from 'fs'
import IGCParser       from 'igc-parser'
import {Track}         from '../src/igc/track.js'
import {Coord}         from '../src/igc/coord.js'

const FULL_CIRCLE          = 2 * Math.PI
const MIN_CIRCLE_FIXES     = 9
const QUALITY_MAX_RATIO    = 1.0
const MAX_DT_AVG           = 2.0
const MAX_DT_STEP          = 3.0
const MIN_AIRSPEED         = 5
const MAX_AIRSPEED         = 25
const FIT_RES_MAX          = 4
const AIRSPEED_PRIOR       = 11
const AIRSPEED_PRIOR_SIGMA = 1
const GPS_NOISE_SIGMA      = 0.5
const MAX_WIND_FIT         = 30

const wrapPi = a => {
  while (a >  Math.PI) a -= FULL_CIRCLE
  while (a <= -Math.PI) a += FULL_CIRCLE
  return a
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
const t = track.t, ele = track.ele, n = track.lat.length
const gx      = new Float64Array(n)
const gy      = new Float64Array(n)
const trackHd = new Float64Array(n)
for (let i = 0; i < n; i++) {
  const iPrev = 0 < i     ? i - 1 : i
  const iNext = i < n - 1 ? i + 1 : i
  const dt = t[iNext] - t[iPrev]
  if (dt <= 0) continue
  gx[i] = (track.lon[iNext] - track.lon[iPrev]) * cosLat0 * RE / dt
  gy[i] = (track.lat[iNext] - track.lat[iPrev]) * RE / dt
  trackHd[i] = Math.atan2(gx[i], gy[i])
}

const traceSegment = (a, b) => {
  const m = b - a + 1
  const rej = {
    headTried: 0, segTooShort: 0, noFullCircle: 0, notEnoughFixes: 0,
    meanRateZero: 0, qMetricFail: 0, dtAvgFail: 0, dtStepFail: 0,
    passedToInnerFit: 0, passedFinal: 0,
  }
  if (m < MIN_CIRCLE_FIXES) {rej.segTooShort = 1; return rej}

  const angRate = new Float64Array(m)
  for (let k = 1; k < m; k++) {
    const dt = t[a + k] - t[a + k - 1]
    if (dt <= 0) {angRate[k] = 0; continue}
    angRate[k] = wrapPi(trackHd[a + k] - trackHd[a + k - 1]) / dt
  }

  let head = 0, suspend = 0
  while (head < m - MIN_CIRCLE_FIXES + 1) {
    if (0 < suspend) {head += suspend; suspend = 0; continue}
    rej.headTried++
    let cum = 0, nUsed = 0
    for (let k = head + 1; k < m; k++) {
      cum += wrapPi(trackHd[a + k] - trackHd[a + k - 1])
      nUsed = k - head + 1
      if (Math.abs(cum) > FULL_CIRCLE) break
    }
    if (Math.abs(cum) <= FULL_CIRCLE) {rej.noFullCircle++; break}
    if (nUsed < MIN_CIRCLE_FIXES) {rej.notEnoughFixes++; head++; continue}

    let sumRate = 0
    for (let k = 1; k < nUsed; k++) sumRate += angRate[head + k]
    const meanRate = sumRate / (nUsed - 1)
    if (Math.abs(meanRate) < 1e-6) {rej.meanRateZero++; head++; continue}
    let maxDev = 0
    for (let k = 1; k < nUsed; k++) {
      const d = Math.abs(angRate[head + k] - meanRate)
      if (maxDev < d) maxDev = d
    }
    const qMetric = maxDev / Math.abs(meanRate)
    if (QUALITY_MAX_RATIO <= qMetric) {rej.qMetricFail++; head++; continue}

    const tFirst = t[a + head]
    const tLast  = t[a + head + nUsed - 1]
    const dtAvg  = (tLast - tFirst) / (nUsed - 1)
    if (dtAvg <= 0 || MAX_DT_AVG < dtAvg) {rej.dtAvgFail++; head++; continue}
    let maxStep = 0
    for (let k = 1; k < nUsed; k++) {
      const dt = t[a + head + k] - t[a + head + k - 1]
      if (maxStep < dt) maxStep = dt
    }
    if (MAX_DT_STEP < maxStep) {rej.dtStepFail++; head++; continue}

    rej.passedToInnerFit++
    rej.passedFinal++   // assume passes, since the inner fit gate is the same for both algos
    suspend = (nUsed >> 2) || 1
    head++
  }
  return rej
}

console.log(`Full-res track: ${n} fixes, ${track.thermals.length} thermals`)
console.log()
console.log('Per-thermal outer-loop rejection breakdown (cosfit/mean shared gates):')
console.log('  T#  fixes  duration   tried qMetricFail dtAvg dtStep passed')
let totalTried = 0, totalQMetric = 0, totalPassed = 0
for (let s = 0; s < track.thermals.length; s++) {
  const [a, b] = track.thermals[s]
  const dur = (t[b] - t[a]).toFixed(0)
  const r = traceSegment(a, b)
  totalTried += r.headTried
  totalQMetric += r.qMetricFail
  totalPassed += r.passedFinal
  console.log(`  ${(s + 1).toString().padEnd(3)} ${(b - a + 1).toString().padStart(4)}   ${dur.padStart(5)}s    ${
    r.headTried.toString().padStart(5)} ${r.qMetricFail.toString().padStart(10)}   ${
    r.dtAvgFail.toString().padStart(3)}   ${r.dtStepFail.toString().padStart(4)}   ${
    r.passedFinal.toString().padStart(5)}`)
}
console.log()
console.log(`Totals across all thermals: tried ${totalTried}, qMetricFail ${totalQMetric} (${(100*totalQMetric/totalTried).toFixed(0)}%), passed ${totalPassed} (${(100*totalPassed/totalTried).toFixed(0)}%)`)

// Sanity: compute fix-rate stats per thermal segment.
console.log()
console.log('Fix-spacing diagnostic across thermals:')
console.log('  T#  meandt  maxdt  count_dt>2  count_dt>3')
for (let s = 0; s < track.thermals.length; s++) {
  const [a, b] = track.thermals[s]
  let sum = 0, max = 0, n2 = 0, n3 = 0
  for (let i = a + 1; i <= b; i++) {
    const dt = t[i] - t[i - 1]
    sum += dt
    if (max < dt) max = dt
    if (dt > 2) n2++
    if (dt > 3) n3++
  }
  const m = b - a
  console.log(`  ${(s+1).toString().padEnd(3)} ${(sum/m).toFixed(2).padStart(5)}   ${max.toFixed(1).padStart(4)}      ${n2.toString().padStart(4)}      ${n3.toString().padStart(4)}`)
}
