// Run the actual fitCirclesInSegment but with logging temporarily.
import {readFileSync} from 'fs'
import IGCParser from 'igc-parser'
import {trackFromParsed} from '../src/igc/parser.js'

const text = readFileSync('/mnt/user-data/uploads/2026-04-26-XCT-JCO-01.igc', 'utf8')
const parsed = IGCParser.parse(text, {lenient: true})
const track = trackFromParsed(parsed, 'JCO')

const R = 6371000, n = track.lat.length, lat0 = track.lat[n>>1], cosLat = Math.cos(lat0)
const gx = new Float64Array(n), gy = new Float64Array(n), th = new Float64Array(n)
for (let i = 0; i < n; i++) {
  const ip = i>0?i-1:i, iN = i<n-1?i+1:i
  const dt = track.t[iN]-track.t[ip]
  if (dt<=0) continue
  gx[i] = (track.lon[iN]-track.lon[ip])*cosLat*R/dt
  gy[i] = (track.lat[iN]-track.lat[ip])*R/dt
  th[i] = Math.atan2(gx[i],gy[i])
}

// Inline copy of fitCirclesInSegment with logging.
const FULL_CIRCLE = 2*Math.PI
const MIN_CIRCLE_FIXES = 9
const QUALITY_MAX_RATIO = 1.0
const MAX_DT_AVG = 2.0
const MAX_DT_STEP = 3.0
const wrapPi = a => {while(a>Math.PI)a-=2*Math.PI; while(a<=-Math.PI)a+=2*Math.PI; return a}

const seg = track.thermals[0]
const a = seg[0], b = seg[1]
const m = b - a + 1
const t = track.t

// Per-fix angRate
const angRate = new Float64Array(m)
for (let k = 1; k < m; k++) {
  const i = a + k
  const dt = t[i] - t[i-1]
  if (dt > 0) angRate[k] = wrapPi(th[i]-th[i-1])/dt
}

let head = 0
let suspend = 0
let acceptCount = 0
const traceFrom = 620   // start logging once head crosses this (track-frame: a + head)

while (head < m - MIN_CIRCLE_FIXES + 1) {
  if (0 < suspend) {head += suspend; suspend = 0; continue}
  let cum = 0, nUsed = 0
  for (let k = head + 1; k < m; k++) {
    cum += wrapPi(th[a+k] - th[a+k-1])
    nUsed = k - head + 1
    if (Math.abs(cum) > FULL_CIRCLE) break
  }
  const trk = a + head
  const dolog = trk >= traceFrom
  if (Math.abs(cum) <= FULL_CIRCLE) {if (dolog) console.log(`track=${trk}: ran out`); break}
  if (nUsed < MIN_CIRCLE_FIXES) {if (dolog) console.log(`track=${trk}: nUsed=${nUsed} too small`); head += 1; continue}

  let sumRate = 0
  for (let k = 1; k < nUsed; k++) sumRate += angRate[head + k]
  const meanRate = sumRate / (nUsed - 1)
  if (Math.abs(meanRate) < 1e-6) {if (dolog) console.log(`track=${trk}: zero meanRate`); head += 1; continue}
  let maxDev = 0
  for (let k = 1; k < nUsed; k++) {
    const d = Math.abs(angRate[head+k] - meanRate)
    if (maxDev < d) maxDev = d
  }
  const qMetric = maxDev / Math.abs(meanRate)
  if (QUALITY_MAX_RATIO <= qMetric) {if (dolog) console.log(`track=${trk} nUsed=${nUsed}: qMetric=${qMetric.toFixed(2)} REJECT (quality)`); head += 1; continue}

  const tFirst = t[a + head]
  const tLast  = t[a + head + nUsed - 1]
  const dtAvg  = (tLast - tFirst) / (nUsed - 1)
  if (dtAvg <= 0 || MAX_DT_AVG < dtAvg) {if (dolog) console.log(`track=${trk}: dtAvg=${dtAvg.toFixed(2)} REJECT`); head += 1; continue}
  let maxStep = 0
  for (let k = 1; k < nUsed; k++) {
    const dt = t[a + head + k] - t[a + head + k - 1]
    if (maxStep < dt) maxStep = dt
  }
  if (MAX_DT_STEP < maxStep) {if (dolog) console.log(`track=${trk} nUsed=${nUsed}: maxStep=${maxStep} REJECT (gap)`); head += 1; continue}

  // Accepted!
  acceptCount++
  if (dolog) console.log(`track=${trk} nUsed=${nUsed}: ACCEPT (qMetric=${qMetric.toFixed(2)} maxStep=${maxStep})`)
  suspend = (nUsed >> 2) || 1
  head += 1
}
console.log(`Total accepted: ${acceptCount}`)
