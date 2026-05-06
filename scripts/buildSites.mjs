// Build script: takes the raw XContest sites JSON and produces two
// committed files under src/igc/sites/:
//
//   takeoffs.json  - flat array of [lat, lon, name, iso, geoidOffsetM]
//                    tuples sorted ascending by lat (binary search at
//                    lookup time). geoidOffsetM is the EGM96-vs-WGS84
//                    height difference at the site, used to convert
//                    IGC orthometric altitudes into Cesium's
//                    ellipsoidal frame at render time. Rounded to
//                    0.1m (geoid varies smoothly at that scale).
//   countries.json - { iso: fullName } map for tooltip rendering.
//
// Usage: node scripts/buildSites.mjs <path-to-xcontest-sites.json>
//
// Re-run when the source dataset updates.

import fs                   from 'fs'
import path                 from 'path'
import {fileURLToPath}      from 'url'
import * as egm96           from 'egm96-universal'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const OUT_DIR   = path.resolve(__dirname, '../src/igc/sites')

const src = process.argv[2]
if (!src) {
  console.error('usage: node scripts/buildSites.mjs <xcontest-sites.json>')
  process.exit(1)
}

const sites = JSON.parse(fs.readFileSync(src, 'utf8'))

const takeoffs = []
const countries = {}
for (const s of sites) {
  countries[s.countryIso] = s.countryName
  for (const t of s.takeoffs || []) {
    const p = t.position
    const offset = Math.round(egm96.meanSeaLevel(p.latitude, p.longitude) * 10) / 10
    takeoffs.push([p.latitude, p.longitude, t.name, s.countryIso, offset])
  }
}

takeoffs.sort((a, b) => a[0] - b[0])

fs.mkdirSync(OUT_DIR, {recursive: true})
fs.writeFileSync(path.join(OUT_DIR, 'takeoffs.json'),
  JSON.stringify(takeoffs))
fs.writeFileSync(path.join(OUT_DIR, 'countries.json'),
  JSON.stringify(countries, null, 2))

const tBytes = fs.statSync(path.join(OUT_DIR, 'takeoffs.json')).size
const cBytes = fs.statSync(path.join(OUT_DIR, 'countries.json')).size
console.log(`wrote ${takeoffs.length} takeoffs (${tBytes} bytes), `
  + `${Object.keys(countries).length} countries (${cBytes} bytes)`)
