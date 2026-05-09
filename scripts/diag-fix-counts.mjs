// Count fixes through the pipeline:
//   raw IGC → outlier-rejected (post-_filter) → decimated (post-Track.decimate)
// Run once with current code (smoothing on), then with a one-line override
// that disables smoothing in _filter. Reports per-flight counts and totals.

import {readFileSync} from 'fs'
import IGCParser       from 'igc-parser'
import {Track}         from '../src/igc/track.js'
import {Coord}         from '../src/igc/coord.js'
import {trackFromParsed} from '../src/igc/parser.js'

const paths = process.argv.slice(2)
if (!paths.length) {console.error('usage: ... <igc>...'); process.exit(1)}

let totalRaw = 0, totalFiltered = 0, totalDecimated = 0
console.log(`  raw       filtered  decimated  ele drop% to dec  filename`)
for (const path of paths) {
  const text = readFileSync(path, 'utf8')
  const parsed = IGCParser.parse(text, {lenient: true})
  const fixes = parsed.fixes
  const elev = fixes.map(f =>
    Number.isFinite(f.pressureAltitude) ? f.pressureAltitude : f.gpsAltitude || 0)
  const full = fixes.map((f, i) =>
    Coord.deg(f.latitude, f.longitude, elev[i], new Date(f.timestamp)))

  const filtered = Track._filter(full)
  // trackFromParsed runs the full pipeline including decimate.
  const tr = trackFromParsed(parsed, path.split('/').pop())

  const raw = full.length
  const fil = filtered.length
  const dec = tr.lat.length
  totalRaw += raw; totalFiltered += fil; totalDecimated += dec
  const dropPct = (100 * (1 - dec / fil)).toFixed(0)
  console.log(`  ${raw.toString().padStart(6)}  ${fil.toString().padStart(7)}   ${
    dec.toString().padStart(7)}    ${dropPct.padStart(4)}%          ${
    path.split('/').pop()}`)
}
console.log(`\nTotals: raw=${totalRaw} filtered=${totalFiltered} decimated=${totalDecimated}`)
console.log(`  filtered → decimated: dropped ${(100 * (1 - totalDecimated / totalFiltered)).toFixed(1)}%`)
