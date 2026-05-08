// For T1, print wind values at each fix in and around the segment.
// We want to see: do the wind values change near the boundary, and
// does that change look like exit-bias?

import {readFileSync} from 'fs'
import IGCParser from 'igc-parser'
import {trackFromParsed} from '../src/igc/parser.js'

const text = readFileSync('/mnt/user-data/uploads/2026-04-26-XCT-JCO-01.igc', 'utf8')
const parsed = IGCParser.parse(text, {lenient: true})
const track = trackFromParsed(parsed, 'JCO')

const [a, b] = track.thermals[0]   // T1
console.log(`T1: fixes ${a}..${b}`)

// Sample wind values: every 30th fix, plus boundary +/- 30
const sample = []
for (let i = a - 60; i <= b + 60; i += 30) sample.push(i)
for (const i of [a - 5, a - 1, a, a + 1, a + 5, b - 5, b - 1, b, b + 1, b + 5])
  if (i >= 0 && i < track.lat.length) sample.push(i)
sample.sort((p, q) => p - q)

console.log(`fix\trel_to_seg\twindX\twindY\t|wind|`)
for (const i of sample) {
  const wx = track.windX[i], wy = track.windY[i]
  const mag = Number.isFinite(wx) ? Math.hypot(wx, wy).toFixed(2) : 'nan'
  const rel = i < a ? `pre-${a-i}` : i > b ? `post-${i-b}` : `in-${i-a}`
  console.log(`${i}\t${rel}\t${wx?.toFixed(2)}\t${wy?.toFixed(2)}\t${mag}`)
}
