// Dump per-thermal diagnostic info for one IGC file.
//
// Usage:
//   node scripts/diag-thermal.mjs <igc> <N>
//
// N is the 1-based thermal number (matches the UI's "T22" label).
// Prints:
//   - Track summary (fix count, thermal count, available wind / thermal models)
//   - The selected thermal's fix range, time range, altitude range, duration
//   - Per-fix climb stats (count of finite values, min, median, mean, max)
//   - Per wind model: % of in-thermal fixes with a finite wind estimate
//   - Per thermal model: core (W, R, ρ from pilot) at start / mid / end
//
// Pure data dump — no formatting beyond column alignment. Pipe through
// `column -t` if you want neater tables.

import {readFileSync} from 'fs'
import IGCParser      from 'igc-parser'
import {analyzeTrack} from '../src/analysis/pipeline.js'

const [,, path, nArg] = process.argv
if (!path || !nArg) {
  console.error('usage: node scripts/diag-thermal.mjs <igc> <N>')
  process.exit(2)
}
const n = parseInt(nArg, 10)
if (!(n > 0)) {
  console.error(`thermal number must be a positive integer, got: ${nArg}`)
  process.exit(2)
}

const text = readFileSync(path, 'utf8')
const tr   = analyzeTrack(IGCParser.parse(text, {lenient: true}),
                          path.split('/').pop().replace(/\.igc$/i, ''))

console.log(`${tr.filename}: ${tr.lat.length} fixes, ${tr.thermals.length} thermals`)
console.log(`Wind models:    ${tr.windModels.map(w => w.name).join(', ')}`)
console.log(`Thermal models: ${tr.thermalModels.map(m => m.name).join(', ')}`)

if (n > tr.thermals.length) {
  console.error(`\nNo T${n}: only ${tr.thermals.length} thermal(s) in this track`)
  process.exit(1)
}

const [a, b] = tr.thermals[n - 1]
const dur    = tr.t[b] - tr.t[a]
const dz     = tr.ele[b] - tr.ele[a]

console.log(`\nT${n}: fixes [${a}, ${b}] (${b - a + 1} fixes)`)
console.log(`  alt range: ${tr.ele[a].toFixed(0)} → ${tr.ele[b].toFixed(0)} m  (Δ ${dz.toFixed(0)}m)`)
console.log(`  duration:  ${dur.toFixed(0)}s`)
console.log(`  avg climb: ${(dz / dur).toFixed(2)} m/s`)

// Per-fix climb stats (drops non-finite).
const climbs = []
for (let i = a; i <= b; i++)
  if (Number.isFinite(tr.climb[i])) climbs.push(tr.climb[i])
if (climbs.length) {
  climbs.sort((p, q) => p - q)
  const mean = climbs.reduce((s, v) => s + v, 0) / climbs.length
  const med  = climbs[climbs.length >> 1]
  console.log(`  per-fix climb: n=${climbs.length}`
            + ` min=${climbs[0].toFixed(2)}`
            + ` median=${med.toFixed(2)}`
            + ` mean=${mean.toFixed(2)}`
            + ` max=${climbs[climbs.length - 1].toFixed(2)} m/s`)
}

// Wind coverage: % of in-thermal fixes with a finite wind vector,
// per wind model.
console.log(`\nWind coverage in T${n}:`)
for (const wm of tr.windModels) {
  let finite = 0
  for (let i = a; i <= b; i++)
    if (Number.isFinite(wm.windX[i])) finite++
  const pct = (100 * finite / (b - a + 1)).toFixed(1)
  console.log(`  ${wm.name.padEnd(12)}  ${finite}/${b - a + 1}  (${pct}%)`)
}

// Per thermal-model core at the segment endpoints and midpoint.
// Pilot frame: ρ = √(coreX² + coreY²) — distance pilot→core.
const sample = (m, label, i) => {
  const cx = m.coreX[i], cy = m.coreY[i]
  const w  = m.coreStrength[i], r = m.coreRadius[i]
  if (!Number.isFinite(cx)) return `${label}: —`
  const rho = Math.hypot(cx, cy)
  return `${label}: ρ=${rho.toFixed(0).padStart(4)}m  W=${w.toFixed(2)}  R=${r.toFixed(0).padStart(3)}`
}
console.log(`\nThermal-model cores at T${n} start / mid / end:`)
const mid = (a + b) >> 1
for (const m of tr.thermalModels) {
  console.log(`  ${m.name.padEnd(18)}  `
            + sample(m, 'start', a) + '   '
            + sample(m, 'mid',   mid) + '   '
            + sample(m, 'end',   b))
}
