import {readFileSync} from 'fs'
import IGCParser from 'igc-parser'
import {trackFromParsed} from '../src/igc/parser.js'

const text = readFileSync('/mnt/user-data/uploads/2026-04-26-XCT-JCO-01.igc', 'utf8')
const parsed = IGCParser.parse(text, {lenient: true})
const track = trackFromParsed(parsed, 'JCO')

let segIdx = 0
for (const seg of track.thermals) {
  segIdx++
  if (![3, 7, 9, 15, 20].includes(segIdx)) continue
  const [a, b] = seg
  const m = (a + b) >> 1
  const px = track.coreX_poly[m], py = track.coreY_poly[m]
  const ex = track.coreX_ekf[m],  ey = track.coreY_ekf[m]
  const dist = Math.hypot(px - ex, py - ey)
  console.log(`T${segIdx}: poly core (${px?.toFixed(0)}, ${py?.toFixed(0)})  ekf core (${ex?.toFixed(0)}, ${ey?.toFixed(0)})  dist=${dist.toFixed(0)}m  R_poly=${track.coreRadius_poly[m]?.toFixed(0)} W_poly=${track.coreStrength_poly[m]?.toFixed(2)}`)
}
