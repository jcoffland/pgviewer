// Run estimateCorePoly via the actual exported function, just like
// parser.js does. Then inspect the per-fix output arrays for the
// known-passing thermals (T7, T10, T18, T19, T20, T21).

import {readFileSync} from 'fs'
import IGCParser from 'igc-parser'
import {Coord} from '../src/igc/coord.js'
import {Track} from '../src/igc/track.js'
import {estimateWind} from '../src/igc/windModel.js'
import {estimateCorePoly} from '../src/igc/polyCore.js'

const text = readFileSync('/mnt/user-data/uploads/2026-04-26-XCT-JCO-01.igc', 'utf8')
const parsed = IGCParser.parse(text, {lenient: true})
const fixes = parsed.fixes
const elev = fixes.map(f => f.gpsAltitude || 0)
const full = fixes.map((f, i) =>
  Coord.deg(f.latitude, f.longitude, elev[i], new Date(f.timestamp)))
const filtered = Track._filter(full)
const track = new Track(filtered, {filename: 'JCO'})
estimateWind(track)

estimateCorePoly(track)

const expectPass = [7, 10, 18, 19, 20, 21]
let segIdx = 0
for (const seg of track.thermals) {
  segIdx++
  const a = seg[0]
  const mid = (seg[0] + seg[1]) >> 1
  const W   = track.coreStrength[mid]
  const R   = track.coreRadius[mid]
  const X   = track.coreX[mid]
  const Y   = track.coreY[mid]
  const V   = track.coreVar[mid]
  const expected = expectPass.includes(segIdx) ? 'PASS' : 'fail'
  const got = Number.isFinite(W) ? 'WROTE' : 'nan'
  console.log(`T${segIdx} expected=${expected} got=${got}  W=${W?.toFixed(2)} R=${R?.toFixed(0)} X=${X?.toFixed(0)} Y=${Y?.toFixed(0)} var=${V?.toExponential(2)}`)
}
