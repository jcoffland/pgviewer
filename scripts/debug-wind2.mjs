// Compare new circle-based wind to what we know from yesterday's
// debug-wind.mjs run (old algorithm). Print wind values across T1
// to see whether the boundary bias at the top (fixes 578-685) is gone.

import {readFileSync} from 'fs'
import IGCParser from 'igc-parser'
import {trackFromParsed} from '../src/igc/parser.js'

const text = readFileSync('/mnt/user-data/uploads/2026-04-26-XCT-JCO-01.igc', 'utf8')
const parsed = IGCParser.parse(text, {lenient: true})
const track = trackFromParsed(parsed, 'JCO')

const [a, b] = track.thermals[0]
console.log(`T1: fixes ${a}..${b}`)
console.log(`fix\trel\twindX\twindY\t|wind|`)
const sample = []
for (let i = a; i <= b; i += 30) sample.push(i)
sample.push(a, b)
for (const i of [a + 1, a + 5, b - 1, b - 5, 578, 608, 668, 680])
  if (a <= i && i <= b) sample.push(i)
sample.sort((p, q) => p - q)

for (const i of sample) {
  const wx = track.windX[i], wy = track.windY[i]
  const mag = Number.isFinite(wx) ? Math.hypot(wx, wy).toFixed(2) : 'nan'
  const rel = `in-${i-a}`
  console.log(`${i}\t${rel}\t${wx?.toFixed(2)}\t${wy?.toFixed(2)}\t${mag}`)
}

// Also print pre/post-segment values to check store extrapolation
console.log('\nBefore/after T1:')
for (const i of [a - 60, a - 30, a - 5, b + 5, b + 30, b + 60]) {
  if (i < 0 || i >= track.lat.length) continue
  const wx = track.windX[i], wy = track.windY[i]
  const mag = Number.isFinite(wx) ? Math.hypot(wx, wy).toFixed(2) : 'nan'
  const rel = i < a ? `pre-${a-i}` : `post-${i-b}`
  console.log(`${i}\t${rel}\t${wx?.toFixed(2)}\t${wy?.toFixed(2)}\t${mag}`)
}
