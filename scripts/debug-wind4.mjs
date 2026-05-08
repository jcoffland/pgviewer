import {readFileSync} from 'fs'
import IGCParser from 'igc-parser'
import {trackFromParsed} from '../src/igc/parser.js'

const text = readFileSync('/mnt/user-data/uploads/2026-04-26-XCT-JCO-01.igc', 'utf8')
const parsed = IGCParser.parse(text, {lenient: true})
const track = trackFromParsed(parsed, 'JCO')

const a = track.thermals[0][0]
console.log(`fix at index ${a}: t=${track.t[a]} ele=${track.ele[a]} windX=${track.windX[a]}`)
const mid = (track.thermals[0][0] + track.thermals[0][1]) >> 1
console.log(`fix at index ${mid}: t=${track.t[mid]} ele=${track.ele[mid]} windX=${track.windX[mid]}`)

// Print the per-fix windX over the whole track in chunks
let nFin = 0, nNan = 0
for (let i = 0; i < track.lat.length; i++) {
  if (Number.isFinite(track.windX[i])) nFin++
  else nNan++
}
console.log(`Total fixes: ${track.lat.length} finite=${nFin} nan=${nNan}`)
