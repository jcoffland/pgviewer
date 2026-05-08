// Debug script to figure out why polyCore rejects every thermal.
// Reads Joseph's IGC, runs the full pipeline, then for each thermal
// segment runs polyCore's logic step by step and prints why it fails.

import {readFileSync} from 'fs'
import IGCParser from 'igc-parser'
import {Coord} from '../src/igc/coord.js'
import {Track} from '../src/igc/track.js'
import {estimateWind} from '../src/igc/windModel.js'

const text = readFileSync('/mnt/user-data/uploads/2026-04-26-XCT-JCO-01.igc', 'utf8')
const parsed = IGCParser.parse(text, {lenient: true})
const fixes = parsed.fixes
const elev = fixes.map(f => f.gpsAltitude || 0)
const full = fixes.map((f, i) =>
  Coord.deg(f.latitude, f.longitude, elev[i], new Date(f.timestamp)))
const filtered = Track._filter(full)
const track = new Track(filtered, {filename: 'JCO'})
estimateWind(track)

console.log('thermals:', track.thermals?.length)

const R_EARTH = 6371000
const lat0    = track.lat[track.lat.length >> 1]
const cosLat0 = Math.cos(lat0)

const trimToWind = (t, a, b) => {
  const wx = t.windX
  let i = a
  while (i <= b && !Number.isFinite(wx[i])) i++
  if (b < i) return [null, null]
  let j = b
  while (a <= j && !Number.isFinite(wx[j])) j--
  return [i, j]
}

let segIdx = 0
for (const seg of track.thermals) {
  segIdx++
  const [a2, b2] = trimToWind(track, seg[0], seg[1])
  if (a2 == null) {console.log(`T${segIdx}: trimmed away`); continue}
  const m = b2 - a2 + 1
  if (m < 6) {console.log(`T${segIdx}: too short m=${m}`); continue}

  // Build air-frame positions with proper wind interpolation across gaps
  const wxi = new Float64Array(m), wyi = new Float64Array(m)
  let prev = a2
  for (let k = 0; k < m; k++) {
    const i = a2 + k
    if (Number.isFinite(track.windX[i])) {
      wxi[k] = track.windX[i]; wyi[k] = track.windY[i]; prev = i; continue
    }
    let nxt = i + 1
    while (nxt <= b2 && !Number.isFinite(track.windX[nxt])) nxt++
    if (b2 < nxt) {wxi[k] = track.windX[prev]; wyi[k] = track.windY[prev]; continue}
    const f = (i - prev) / (nxt - prev)
    wxi[k] = track.windX[prev] * (1-f) + track.windX[nxt] * f
    wyi[k] = track.windY[prev] * (1-f) + track.windY[nxt] * f
  }
  const px = new Float64Array(m)
  const py = new Float64Array(m)
  for (let k = 1; k < m; k++) {
    const i = a2 + k
    const dlat = (track.lat[i] - track.lat[i-1]) * R_EARTH
    const dlon = (track.lon[i] - track.lon[i-1]) * cosLat0 * R_EARTH
    const dt = track.t[i] - track.t[i-1]
    const wxMid = 0.5 * (wxi[k] + wxi[k-1])
    const wyMid = 0.5 * (wyi[k] + wyi[k-1])
    px[k] = px[k-1] + (dlon - wxMid * dt)
    py[k] = py[k-1] + (dlat - wyMid * dt)
  }

  // Use climb as a quick netto proxy for diagnosis
  const netto = new Float64Array(m)
  for (let k = 0; k < m; k++) netto[k] = track.climb[a2 + k]

  // Center
  let cx = 0, cy = 0
  for (let k = 0; k < m; k++) {cx += px[k]; cy += py[k]}
  cx /= m; cy /= m
  const xs = new Float64Array(m)
  const ys = new Float64Array(m)
  for (let k = 0; k < m; k++) {xs[k] = px[k] - cx; ys[k] = py[k] - cy}

  // Span
  let xMin=Infinity, xMax=-Infinity, yMin=Infinity, yMax=-Infinity
  for (let k = 0; k < m; k++) {
    if (xs[k]<xMin) xMin=xs[k]; if (xMax<xs[k]) xMax=xs[k]
    if (ys[k]<yMin) yMin=ys[k]; if (yMax<ys[k]) yMax=ys[k]
  }

  // Fit
  const N = new Float64Array(36)
  const r = new Float64Array(6)
  for (let k = 0; k < m; k++) {
    const x = xs[k], y = ys[k]
    const phi = [1, x, y, x*x, x*y, y*y]
    const w = netto[k]
    for (let i = 0; i < 6; i++) {
      r[i] += phi[i] * w
      for (let j = 0; j <= i; j++) N[i*6+j] += phi[i] * phi[j]
    }
  }
  for (let i = 0; i < 6; i++)
    for (let j = i+1; j < 6; j++) N[i*6+j] = N[j*6+i]

  const M = new Float64Array(42)
  for (let i = 0; i < 6; i++) {
    for (let j = 0; j < 6; j++) M[i*7+j] = N[i*6+j]
    M[i*7+6] = r[i]
  }
  let singular = false
  for (let p = 0; p < 6; p++) {
    let pr = p, pv = Math.abs(M[p*7+p])
    for (let k = p+1; k < 6; k++) {
      const v = Math.abs(M[k*7+p]); if (pv < v) {pv = v; pr = k}
    }
    if (pv < 1e-12) {singular = true; break}
    if (pr != p)
      for (let c = 0; c < 7; c++) {
        const t = M[p*7+c]; M[p*7+c] = M[pr*7+c]; M[pr*7+c] = t
      }
    const inv = 1 / M[p*7+p]
    for (let c = 0; c < 7; c++) M[p*7+c] *= inv
    for (let k = 0; k < 6; k++) {
      if (k == p) continue
      const f = M[k*7+p]; if (f == 0) continue
      for (let c = 0; c < 7; c++) M[k*7+c] -= f * M[p*7+c]
    }
  }

  if (singular) {
    console.log(`T${segIdx}: m=${m} span=${(xMax-xMin).toFixed(0)}x${(yMax-yMin).toFixed(0)}m  SINGULAR`)
    continue
  }
  const aC = M[0*7+6], bC = M[1*7+6], cC = M[2*7+6]
  const dC = M[3*7+6], eC = M[4*7+6], fC = M[5*7+6]
  const detH = 4*dC*fC - eC*eC
  const dPlusF = dC + fC
  const isPeak = dPlusF < 0 && detH > 0

  let W_raw = NaN, R = NaN, xc = NaN, yc = NaN
  if (isPeak) {
    const xcL = (-2*fC*bC + eC*cC) / detH
    const ycL = (eC*bC - 2*dC*cC) / detH
    xc = xcL + cx; yc = ycL + cy
    W_raw = aC + bC*xcL + cC*ycL + dC*xcL*xcL + eC*xcL*ycL + fC*ycL*ycL
    const r2 = -2 * W_raw / dPlusF
    R = r2 > 0 ? Math.sqrt(r2) : NaN
  }

  console.log(`T${segIdx}: m=${m} span=${(xMax-xMin).toFixed(0)}x${(yMax-yMin).toFixed(0)}m`,
              `d+f=${dPlusF.toExponential(2)} detH=${detH.toExponential(2)} peak=${isPeak}`,
              isPeak ? `W=${W_raw.toFixed(2)} R=${R.toFixed(0)} core=(${xc.toFixed(0)},${yc.toFixed(0)})` : '')
}
