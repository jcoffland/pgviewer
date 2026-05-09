// Count pilot-pilot encounters at multiple (d_space, d_alt, d_time)
// buckets across a set of flights. Output: per-bucket count of encounter
// fix-pairs, and how many DISTINCT pilot pairs they involve.
//
// Usage: node scripts/encounter-count.mjs <igc1> <igc2> [...]
//
// Encounter = (fix from pilot A, fix from pilot B) where:
//   horizontal distance ≤ d_space
//   altitude difference ≤ d_alt
//   timestamp difference ≤ d_time
//
// We only use raw fix data (lat/lon/ele/t) — no thermal models needed
// for this scan. Faster than going through trackFromParsed.

import {readFileSync} from 'fs'
import IGCParser       from 'igc-parser'

const R_EARTH = 6371000

const parseFile = path => {
  const text   = readFileSync(path, 'utf8')
  const parsed = IGCParser.parse(text, {lenient: true})
  const fixes  = parsed.fixes || []
  const name   = path.split('/').pop().replace(/\.igc$/i, '')
  // Extract lat (rad), lon (rad), ele (m), t (ms).
  const n   = fixes.length
  const lat = new Float64Array(n)
  const lon = new Float64Array(n)
  const ele = new Float32Array(n)
  const t   = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    const f = fixes[i]
    lat[i] = f.latitude  * Math.PI / 180
    lon[i] = f.longitude * Math.PI / 180
    ele[i] = f.gpsAltitude || f.pressureAltitude || 0
    t  [i] = f.timestamp
  }
  return {name, lat, lon, ele, t, n}
}


const BUCKETS = [
  {d: 100, alt:  25, dt: 10},
  {d: 100, alt:  25, dt: 30},
  {d: 200, alt:  25, dt: 30},
  {d: 300, alt:  25, dt: 30},
  {d: 500, alt:  25, dt: 30},
  {d: 500, alt:  25, dt: 60},
  {d: 500, alt:  50, dt: 60},
  {d: 1000,alt:  50, dt: 60},
]


const main = () => {
  const paths = process.argv.slice(2)
  if (!paths.length) {
    console.error('usage: node scripts/encounter-count.mjs <igc1> [...]')
    process.exit(1)
  }
  const flights = paths.map(parseFile)
  console.log(`Loaded ${flights.length} flights:`)
  for (const f of flights) {
    const tStart = new Date(f.t[0]).toISOString().slice(11, 19)
    const tEnd   = new Date(f.t[f.n - 1]).toISOString().slice(11, 19)
    console.log(`  ${f.name.padEnd(40)} ${f.n} fixes  ${tStart}–${tEnd}`)
  }

  // Reference latitude for local flat-Earth meters projection.
  let latRef = 0, latRefN = 0
  for (const f of flights) {
    latRef += f.lat[f.n >> 1]
    latRefN++
  }
  latRef /= latRefN
  const cosLatRef = Math.cos(latRef)

  // Stats per bucket: count, set of pilot pairs.
  const stats = BUCKETS.map(b => ({...b, count: 0, pairs: new Set()}))
  const maxD2 = Math.max(...BUCKETS.map(b => b.d)) ** 2
  const maxAlt = Math.max(...BUCKETS.map(b => b.alt))
  const maxDtMs = Math.max(...BUCKETS.map(b => b.dt)) * 1000

  // Brute force: for each pair (A, B) with A.idx < B.idx, walk both
  // tracks with two-pointer in time order.
  let totalCmp = 0
  for (let ai = 0; ai < flights.length; ai++) {
    for (let bi = ai + 1; bi < flights.length; bi++) {
      const A = flights[ai], B = flights[bi]
      const pairKey = `${A.name}↔${B.name}`
      // Walk A's fixes; for each, scan B's fixes within ±maxDtMs.
      let bLo = 0
      for (let i = 0; i < A.n; i++) {
        const tA = A.t[i]
        // Advance bLo to first B-fix with t >= tA - maxDtMs.
        while (bLo < B.n && B.t[bLo] < tA - maxDtMs) bLo++
        for (let j = bLo; j < B.n; j++) {
          const tB = B.t[j]
          if (tB > tA + maxDtMs) break
          totalCmp++
          // Approximate horizontal distance using flat-Earth meters.
          const dx = (B.lon[j] - A.lon[i]) * cosLatRef * R_EARTH
          const dy = (B.lat[j] - A.lat[i])           * R_EARTH
          const d2 = dx * dx + dy * dy
          if (d2 > maxD2) continue
          const dAlt = Math.abs(B.ele[j] - A.ele[i])
          if (dAlt > maxAlt) continue
          const dt = Math.abs(tB - tA) / 1000
          // Increment all buckets this fix-pair satisfies.
          for (const s of stats) {
            if (d2 <= s.d * s.d && dAlt <= s.alt && dt <= s.dt) {
              s.count++
              s.pairs.add(pairKey)
            }
          }
        }
      }
    }
  }

  console.log(`\nTotal pair-fix comparisons: ${totalCmp}`)
  console.log('\nEncounter buckets:')
  console.log('  ' + 'd_space'.padStart(8) + 'd_alt'.padStart(7) +
              ' d_time'.padStart(8) + '   nFixPairs'.padStart(13) +
              '   pilotPairs'.padStart(13))
  for (const s of stats) {
    console.log(`  ${(s.d + 'm').padStart(8)} ${(s.alt + 'm').padStart(7)}` +
                ` ${(s.dt + 's').padStart(7)}   ${s.count.toString().padStart(10)}` +
                `   ${s.pairs.size.toString().padStart(10)}`)
  }
}


main()
