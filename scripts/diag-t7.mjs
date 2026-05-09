// Inspect T7 of GXX: why does the cylinder render yellow when the pilot
// is in strong (red-coded) lift?

import {readFileSync} from 'fs'
import IGCParser       from 'igc-parser'
import {trackFromParsed} from '../src/igc/parser.js'

const path = process.argv[2]
const text = readFileSync(path, 'utf8')
const tr   = trackFromParsed(IGCParser.parse(text, {lenient: true}),
                              path.split('/').pop().replace(/\.igc$/i, ''))

const segIdx = 6  // T7 = index 6
const [a, b] = tr.thermals[segIdx]
console.log(`T7: fixes [${a}, ${b}], ${b - a + 1} fixes`)
console.log(`  alt range: ${tr.ele[a].toFixed(0)} → ${tr.ele[b].toFixed(0)} m, gain ${(tr.ele[b] - tr.ele[a]).toFixed(0)}m`)
console.log(`  duration: ${(tr.t[b] - tr.t[a]).toFixed(0)}s`)
console.log(`  avg climb (z gain / dt): ${((tr.ele[b] - tr.ele[a]) / (tr.t[b] - tr.t[a])).toFixed(2)} m/s`)
console.log()

// Per-fix climb stats
const climb = []
for (let i = a; i <= b; i++) if (Number.isFinite(tr.climb[i])) climb.push(tr.climb[i])
climb.sort((p, q) => p - q)
const cMean = climb.reduce((s, v) => s + v, 0) / climb.length
console.log(`Per-fix CLIMB (m/s): min=${climb[0].toFixed(2)} p10=${climb[Math.floor(climb.length*0.1)].toFixed(2)} med=${climb[climb.length>>1].toFixed(2)} p90=${climb[Math.floor(climb.length*0.9)].toFixed(2)} max=${climb[climb.length-1].toFixed(2)} mean=${cMean.toFixed(2)}`)

// Per-fix W (coreStrength) stats for each model
console.log()
console.log('Per-fix coreStrength (W) by thermal model (m/s):')
for (const m of tr.thermalModels) {
  const W = []
  for (let i = a; i <= b; i++) if (Number.isFinite(m.coreStrength[i])) W.push(m.coreStrength[i])
  if (!W.length) {console.log(`  ${m.name}: no data`); continue}
  W.sort((p, q) => p - q)
  const mean = W.reduce((s, v) => s + v, 0) / W.length
  console.log(`  ${m.name.padEnd(14)}: min=${W[0].toFixed(2)} p10=${W[Math.floor(W.length*0.1)].toFixed(2)} med=${W[W.length>>1].toFixed(2)} p90=${W[Math.floor(W.length*0.9)].toFixed(2)} max=${W[W.length-1].toFixed(2)} mean=${mean.toFixed(2)}`)
}

// Cylinder rendering color = mean(W) - 1.5
console.log()
console.log('Cylinder color value (mean W - 1.5 m/s, used for colormap):')
for (const m of tr.thermalModels) {
  let sum = 0, n = 0
  for (let i = a; i <= b; i++) if (Number.isFinite(m.coreStrength[i])) {sum += m.coreStrength[i]; n++}
  const meanW = n ? sum / n : NaN
  console.log(`  ${m.name.padEnd(14)}: mean W = ${meanW.toFixed(2)} m/s, color = ${(meanW - 1.5).toFixed(2)}`)
}

// Per-fix coreResid (predicted - observed netto) — if positive, model
// over-predicts; if negative, under-predicts.
console.log()
console.log('Per-fix coreResid (predicted - observed netto) by model:')
for (const m of tr.thermalModels) {
  const r = []
  for (let i = a; i <= b; i++) if (Number.isFinite(m.coreResid[i])) r.push(m.coreResid[i])
  if (!r.length) continue
  r.sort((p, q) => p - q)
  const mean = r.reduce((s, v) => s + v, 0) / r.length
  console.log(`  ${m.name.padEnd(14)}: min=${r[0].toFixed(2)} p10=${r[Math.floor(r.length*0.1)].toFixed(2)} med=${r[r.length>>1].toFixed(2)} p90=${r[Math.floor(r.length*0.9)].toFixed(2)} max=${r[r.length-1].toFixed(2)} mean=${mean.toFixed(2)}`)
}

// Distance from pilot to predicted core, per model
console.log()
console.log('Per-fix distance pilot→core (m):')
for (const m of tr.thermalModels) {
  const d = []
  for (let i = a; i <= b; i++) {
    if (Number.isFinite(m.coreX[i]) && Number.isFinite(m.coreY[i]))
      d.push(Math.hypot(m.coreX[i], m.coreY[i]))
  }
  if (!d.length) continue
  d.sort((p, q) => p - q)
  const mean = d.reduce((s, v) => s + v, 0) / d.length
  console.log(`  ${m.name.padEnd(14)}: min=${d[0].toFixed(0)} p10=${d[Math.floor(d.length*0.1)].toFixed(0)} med=${d[d.length>>1].toFixed(0)} p90=${d[Math.floor(d.length*0.9)].toFixed(0)} max=${d[d.length-1].toFixed(0)} mean=${mean.toFixed(0)}`)
}

// Per-fix R
console.log()
console.log('Per-fix coreRadius (R) by model:')
for (const m of tr.thermalModels) {
  const r = []
  for (let i = a; i <= b; i++) if (Number.isFinite(m.coreRadius[i])) r.push(m.coreRadius[i])
  if (!r.length) continue
  r.sort((p, q) => p - q)
  const mean = r.reduce((s, v) => s + v, 0) / r.length
  console.log(`  ${m.name.padEnd(14)}: min=${r[0].toFixed(0)} p10=${r[Math.floor(r.length*0.1)].toFixed(0)} med=${r[r.length>>1].toFixed(0)} p90=${r[Math.floor(r.length*0.9)].toFixed(0)} max=${r[r.length-1].toFixed(0)} mean=${mean.toFixed(0)}`)
}
