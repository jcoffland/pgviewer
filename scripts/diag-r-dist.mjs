// Dump per-model R distributions across the snippet dataset, so we can
// tell whether one model wins at distance just by predicting with much
// larger R values (broader Gaussians = more lift further out).
//
// For each picked thermal in igc/thermals/manifest.json, parse one
// cluster member's snippet through trackFromParsed and pool finite
// coreRadius values per model. Report distribution per model.

import {readFileSync, existsSync} from 'fs'
import {join} from 'path'

const MODELS = [
  'whar cosfit', 'whar mean',
  'tik cosfit',  'tik mean',
  'grad cosfit', 'grad mean',
  'ekf cosfit',  'ekf mean',
]

const {trackFromParsed} = await import('../src/igc/parser.js')
const IGCParser = (await import('igc-parser')).default

const m = JSON.parse(readFileSync('igc/thermals/manifest.json', 'utf8'))
const radii = {}
for (const name of MODELS) radii[name] = []

let nFlights = 0
for (const thermal of m.picked) {
  for (const p of thermal.pilots) {
    if (!p.isClusterMember) continue
    const igcPath = join(thermal.outDir, `${p.pilotId}.igc`)
    if (!existsSync(igcPath)) continue
    try {
      const text = readFileSync(igcPath, 'utf8')
      const parsed = IGCParser.parse(text, {lenient: true})
      const track = trackFromParsed(parsed, p.pilotId)
      for (let mi = 0; mi < MODELS.length; mi++) {
        const tm = track.thermalModels?.[mi]
        if (!tm || tm.name !== MODELS[mi]) continue
        for (const r of tm.coreRadius)
          if (Number.isFinite(r) && r > 0) radii[tm.name].push(r)
      }
      nFlights++
    } catch (e) {/* skip */}
  }
}

console.log(`Sampled R values from ${nFlights} cluster-member snippet fits.\n`)

const stats = arr => {
  arr.sort((a, b) => a - b)
  const n = arr.length
  if (!n) return null
  const pct = q => arr[Math.min(n - 1, Math.floor(n * q))]
  const mean = arr.reduce((a, b) => a + b, 0) / n
  return {n, mean, p05: pct(0.05), p25: pct(0.25),
          med: pct(0.50), p75: pct(0.75), p95: pct(0.95),
          min: arr[0], max: arr[n - 1]}
}

const fmt = v => (v == null ? '   --' : v.toFixed(0).padStart(6))
console.log('  ' + 'model'.padEnd(14) +
            '       n' +
            '   min   p05   p25   med   p75   p95   max  mean')
for (const name of MODELS) {
  const s = stats(radii[name])
  if (!s) {console.log(`  ${name.padEnd(14)}      0`); continue}
  console.log(`  ${name.padEnd(14)} ${s.n.toString().padStart(8)}` +
              ` ${fmt(s.min)}${fmt(s.p05)}${fmt(s.p25)}${fmt(s.med)}` +
              `${fmt(s.p75)}${fmt(s.p95)}${fmt(s.max)}${fmt(s.mean)}`)
}
