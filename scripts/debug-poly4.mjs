// Run the same logic as buildSegmentKnots() on poly's output to see
// whether knots get formed for T20 (the segment that passed the peak
// test with W=4.10, R=300, finite coreVar).

import {readFileSync} from 'fs'
import IGCParser from 'igc-parser'
import {trackFromParsed} from '../src/igc/parser.js'

const text = readFileSync('/mnt/user-data/uploads/2026-04-26-XCT-JCO-01.igc', 'utf8')
const parsed = IGCParser.parse(text, {lenient: true})
const track = trackFromParsed(parsed, 'JCO')

// Switch canonical fields to poly so renderer logic uses poly data
for (const k of ['coreX', 'coreY', 'coreStrength', 'coreRadius', 'coreVar', 'coreResid'])
  track[k] = track[k + '_poly']

const BAND_HEIGHT = 50
const MIN_KNOT_FIXES = 2

let segIdx = 0
for (const seg of track.thermals) {
  segIdx++
  const [a, b] = seg
  const knots = new Map()
  for (let i = a; i <= b; i++) {
    const cx = track.coreX[i], cy = track.coreY[i]
    const r  = track.coreRadius[i], w = track.coreStrength[i]
    const v  = track.coreVar[i],    e = track.ele[i]
    if (!Number.isFinite(cx) || !Number.isFinite(cy)) continue
    if (!Number.isFinite(r)  || !Number.isFinite(w))  continue
    if (!Number.isFinite(v)  || v <= 0)               continue
    const ks = Math.floor(e / BAND_HEIGHT)
    for (const k of [ks, ks + 1]) {
      const dh = Math.abs(e - k * BAND_HEIGHT)
      if (BAND_HEIGHT / 2 < dh) continue
      let knot = knots.get(k)
      if (!knot) {knot = {n: 0}; knots.set(k, knot)}
      knot.n++
    }
  }
  let nKnotsKept = 0
  for (const [k, knot] of knots)
    if (MIN_KNOT_FIXES <= knot.n) nKnotsKept++
  console.log(`T${segIdx} fixes=${b-a+1} knots=${knots.size} kept=${nKnotsKept}`)
}
