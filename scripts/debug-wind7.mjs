// Manually walk the algorithm starting from where the last accepted
// circle ended. See why no further circles emit before T1 boundary.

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

// Pretend we just accepted circle at track index 633, n=15.
// Suspend = 3. So next head is 633+1+3 = 637.
// Try to close a circle from there.
const wrapPi = a => {while(a>Math.PI)a-=2*Math.PI; while(a<=-Math.PI)a+=2*Math.PI; return a}

let head = 637
console.log(`Starting head at track index ${head}`)

while (head < 685 - 9 + 1) {
  // Walk forward, accumulate cum
  let cum = 0
  let nUsed = 0
  for (let i = head + 1; i <= 685; i++) {
    cum += wrapPi(th[i] - th[i-1])
    nUsed = i - head + 1
    if (Math.abs(cum) > 2*Math.PI) break
  }
  if (Math.abs(cum) <= 2*Math.PI) {
    console.log(`head=${head}: ran out of segment at nUsed=${nUsed} cum=${(cum*180/Math.PI).toFixed(0)}°`)
    break
  }
  // Quality
  let sumRate = 0
  // angRate = wrapPi(th[i]-th[i-1])/dt
  const angRate = []
  for (let k = 0; k < nUsed; k++) {
    const i = head + k
    if (k == 0) {angRate.push(0); continue}
    const dt = track.t[i] - track.t[i-1]
    angRate.push(dt > 0 ? wrapPi(th[i]-th[i-1])/dt : 0)
  }
  for (let k = 1; k < nUsed; k++) sumRate += angRate[k]
  const meanRate = sumRate / (nUsed - 1)
  let maxDev = 0
  for (let k = 1; k < nUsed; k++) {
    const d = Math.abs(angRate[k] - meanRate)
    if (maxDev < d) maxDev = d
  }
  const qMetric = Math.abs(meanRate) > 1e-6 ? maxDev / Math.abs(meanRate) : Infinity
  // step
  let maxStep = 0
  for (let k = 1; k < nUsed; k++) {
    const dt = track.t[head+k] - track.t[head+k-1]
    if (maxStep < dt) maxStep = dt
  }
  const dtAvg = (track.t[head+nUsed-1] - track.t[head]) / (nUsed - 1)

  console.log(`head=${head} (track ${head}) nUsed=${nUsed} ends_at=${head+nUsed-1} cum=${(cum*180/Math.PI).toFixed(0)}° qMetric=${qMetric.toFixed(2)} dtAvg=${dtAvg.toFixed(2)}s maxStep=${maxStep}s`)

  // Continue 1 fix forward
  head += 1
}
