// Reproduce cosfit's per-circle pipeline on T22 of the GXX flight,
// counting every rejection point with its per-circle data.
//
// Usage: node scripts/diag-cosfit-t22.mjs <igc>

import {readFileSync} from 'fs'
import IGCParser       from 'igc-parser'
import {trackFromParsed} from '../src/igc/parser.js'

const FULL_CIRCLE          = 2 * Math.PI
const MIN_CIRCLE_FIXES     = 9
const QUALITY_MAX_RATIO    = 1.0
const MAX_WIND_FIT         = 30
const MAX_DT_AVG           = 2.0
const MAX_DT_STEP          = 3.0
const MIN_AIRSPEED         = 5
const MAX_AIRSPEED         = 25
const FIT_RES_MAX          = 4
const AIRSPEED_PRIOR       = 11
const AIRSPEED_PRIOR_SIGMA = 1
const GPS_NOISE_SIGMA      = 0.5

const wrapPi = a => {
  while (a >  Math.PI) a -= FULL_CIRCLE
  while (a <= -Math.PI) a += FULL_CIRCLE
  return a
}

const path = process.argv[2]
const text = readFileSync(path, 'utf8')
const tr   = trackFromParsed(IGCParser.parse(text, {lenient: true}),
                              path.split('/').pop().replace(/\.igc$/i, ''))

const segIdx = 21              // T22 = index 21
const [a, b] = tr.thermals[segIdx]
const m = b - a + 1
console.log(`T${segIdx + 1}: fixes [${a}, ${b}], ${m} fixes total`)
console.log(`  alt range: ${tr.ele[a].toFixed(0)} → ${tr.ele[b].toFixed(0)} m`)
console.log()

// Recompute ground velocity + heading the same way windModel.js does.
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

// Counters
const rej = {
  segTooShort: 0,
  noFullCircle: 0,
  notEnoughFixes: 0,
  meanRateZero: 0,
  qMetricFail: 0,
  dtAvgFail: 0,
  dtStepFail: 0,
  fitDetSingular: 0,
  fitAirspeedBounds: 0,
  fitWindTooHigh: 0,
  fitResMax: 0,
  qualityZero: 0,
  passed: 0,
}

if (m < MIN_CIRCLE_FIXES) {
  rej.segTooShort++
  console.log('Rejected: segment too short')
  process.exit(0)
}

const angRate = new Float64Array(m)
for (let k = 1; k < m; k++) {
  const dt = t[a + k] - t[a + k - 1]
  if (dt <= 0) {angRate[k] = 0; continue}
  angRate[k] = wrapPi(trackHd[a + k] - trackHd[a + k - 1]) / dt
}

const solve3x3 = (M, r) => {
  const a = [M[0], M[1], M[2], r[0],
             M[3], M[4], M[5], r[1],
             M[6], M[7], M[8], r[2]]
  for (let p = 0; p < 3; p++) {
    let pr = p, pv = Math.abs(a[p * 4 + p])
    for (let k = p + 1; k < 3; k++) {
      const v = Math.abs(a[k * 4 + p])
      if (pv < v) {pv = v; pr = k}
    }
    if (pv < 1e-12) return null
    if (pr != p)
      for (let c = 0; c < 4; c++) {
        const tmp = a[p * 4 + c]
        a[p * 4 + c] = a[pr * 4 + c]
        a[pr * 4 + c] = tmp
      }
    const inv = 1 / a[p * 4 + p]
    for (let c = 0; c < 4; c++) a[p * 4 + c] *= inv
    for (let k = 0; k < 3; k++) {
      if (k == p) continue
      const f = a[k * 4 + p]
      if (f == 0) continue
      for (let c = 0; c < 4; c++) a[k * 4 + c] -= f * a[p * 4 + c]
    }
  }
  return [a[3], a[7], a[11]]
}

const cosfitForCircle = (i0, n, qMetric) => {
  let s1 = n
  let sC = 0, sS = 0, sCC = 0, sSS = 0, sCS = 0
  let sG = 0, sGC = 0, sGS = 0
  for (let k = 0; k < n; k++) {
    const i = i0 + k
    const h = trackHd[i]
    const sH = Math.sin(h), cH = Math.cos(h)
    const gs = Math.hypot(gx[i], gy[i])
    sC += cH; sS += sH
    sCC += cH * cH; sSS += sH * sH; sCS += cH * sH
    sG += gs; sGC += gs * cH; sGS += gs * sH
  }
  const lambda = AIRSPEED_PRIOR_SIGMA <= 0 ? 0
                : (GPS_NOISE_SIGMA * GPS_NOISE_SIGMA)
                  / (AIRSPEED_PRIOR_SIGMA * AIRSPEED_PRIOR_SIGMA)
  const M = [s1 + lambda, sC,  sS,
             sC,          sCC, sCS,
             sS,          sCS, sSS]
  const r = [sG + lambda * AIRSPEED_PRIOR, sGC, sGS]
  const sol = solve3x3(M, r)
  if (!sol) return {ok: false, reason: 'fitDetSingular'}
  const airspeed = sol[0]
  const wy = sol[1]
  const wx = sol[2]
  if (airspeed < MIN_AIRSPEED || MAX_AIRSPEED < airspeed)
    return {ok: false, reason: 'fitAirspeedBounds', airspeed}
  const windMag = Math.hypot(wx, wy)
  if (MAX_WIND_FIT <= windMag)
    return {ok: false, reason: 'fitWindTooHigh', windMag}
  let ss = 0
  for (let k = 0; k < n; k++) {
    const i = i0 + k
    const h = trackHd[i]
    const gs = Math.hypot(gx[i], gy[i])
    const pred = airspeed + wy * Math.cos(h) + wx * Math.sin(h)
    ss += (gs - pred) * (gs - pred)
  }
  const rms = Math.sqrt(ss / n)
  if (FIT_RES_MAX < rms)
    return {ok: false, reason: 'fitResMax', rms, airspeed, windMag}
  // estimateQuality
  let q = 5
  if (0.2 < qMetric) q = 4
  if (0.3 < qMetric) q = 3
  if (0.4 < qMetric) q = 2
  if (0.5 < qMetric) q = 1
  if (0.7 < qMetric)
    return {ok: false, reason: 'qualityZero(circleQ>0.7)', qMetric, rms, airspeed, windMag}
  if (2 < rms) q -= 1
  if (rms < 0.5) q += 1
  if (q < 0) q = 0
  if (5 < q) q = 5
  if (q == 0)
    return {ok: false, reason: 'qualityZero(rms-penalty)', qMetric, rms, q, airspeed, windMag}
  return {ok: true, airspeed, wx, wy, rms, qMetric, q}
}

// Walk segment exactly as cosfit does, counting rejections.
let head = 0, suspend = 0, attempts = 0
while (head < m - MIN_CIRCLE_FIXES + 1) {
  if (0 < suspend) {head += suspend; suspend = 0; continue}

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
  if (QUALITY_MAX_RATIO <= qMetric) {
    rej.qMetricFail++
    if (rej.qMetricFail <= 5)
      console.log(`  head=${head} qMetric=${qMetric.toFixed(2)} (rejected: qMetric)`)
    head++; continue
  }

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

  attempts++
  const fit = cosfitForCircle(a + head, nUsed, qMetric)
  if (!fit.ok) {
    rej[fit.reason] = (rej[fit.reason] || 0) + 1
    if ((rej[fit.reason] || 0) <= 5)
      console.log(`  head=${head} nUsed=${nUsed} qMetric=${qMetric.toFixed(2)} reject=${fit.reason} ${
        fit.airspeed != null ? `airspeed=${fit.airspeed.toFixed(2)}` : ''} ${
        fit.windMag != null ? `wind=${fit.windMag.toFixed(2)}` : ''} ${
        fit.rms != null ? `rms=${fit.rms.toFixed(2)}` : ''}`)
    head++; continue
  }
  rej.passed++
  if (rej.passed <= 5)
    console.log(`  head=${head} nUsed=${nUsed} PASSED airspeed=${fit.airspeed.toFixed(2)} wind=${Math.hypot(fit.wx, fit.wy).toFixed(2)} rms=${fit.rms.toFixed(2)} q=${fit.q}`)
  suspend = (nUsed >> 2) || 1
  head++
}

console.log()
console.log(`Total head positions tried: ${m - MIN_CIRCLE_FIXES + 1}`)
console.log(`Cosfit attempts (passed all pre-filters): ${attempts}`)
console.log()
console.log('Rejection counts:')
for (const [k, v] of Object.entries(rej))
  if (v > 0) console.log(`  ${k.padEnd(28)} ${v}`)
