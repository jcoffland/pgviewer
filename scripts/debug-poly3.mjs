// Verify the parser-output → toPlain → fromPlain round trip preserves
// _poly fields and that estimateCorePoly populates _poly. Mirrors the
// sequence parser.js → worker → main thread.

import {readFileSync} from 'fs'
import IGCParser from 'igc-parser'
import {trackFromParsed} from '../src/igc/parser.js'
import {Track} from '../src/igc/track.js'

const text = readFileSync('/mnt/user-data/uploads/2026-04-26-XCT-JCO-01.igc', 'utf8')
const parsed = IGCParser.parse(text, {lenient: true})
const track = trackFromParsed(parsed, 'JCO')

console.log('--- post-parse, before toPlain ---')
for (const suf of ['_ekf', '_lsq', '_grad', '_poly']) {
  const cx = track['coreX' + suf]
  if (!cx) {console.log(`coreX${suf}: MISSING`); continue}
  let nFinite = 0
  for (let i = 0; i < cx.length; i++) if (Number.isFinite(cx[i])) nFinite++
  console.log(`coreX${suf}: len=${cx.length} finite=${nFinite}`)
}

const plain = track.toPlain()
console.log('--- in plain object ---')
for (const suf of ['_ekf', '_lsq', '_grad', '_poly']) {
  const cx = plain['coreX' + suf]
  if (!cx) {console.log(`coreX${suf}: MISSING from plain`); continue}
  let nFinite = 0
  for (let i = 0; i < cx.length; i++) if (Number.isFinite(cx[i])) nFinite++
  console.log(`coreX${suf}: len=${cx.length} finite=${nFinite}`)
}

const t2 = Track.fromPlain(plain)
console.log('--- post-fromPlain ---')
for (const suf of ['_ekf', '_lsq', '_grad', '_poly']) {
  const cx = t2['coreX' + suf]
  if (!cx) {console.log(`coreX${suf}: MISSING after fromPlain`); continue}
  let nFinite = 0
  for (let i = 0; i < cx.length; i++) if (Number.isFinite(cx[i])) nFinite++
  console.log(`coreX${suf}: len=${cx.length} finite=${nFinite}`)
}
