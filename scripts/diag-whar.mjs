// Diagnose whar fits: distributions of R, W0, ρ at scored fixes, and
// final cost decomposition. Compares to col and grad on the same flight.
import {readFileSync} from 'fs'
import IGCParser       from 'igc-parser'
import {trackFromParsed} from '../src/igc/parser.js'

const path = process.argv[2]
const text = readFileSync(path, 'utf8')
const parsed = IGCParser.parse(text, {lenient: true})
const track = trackFromParsed(parsed, path)

const stats = (arr, label) => {
  const v = arr.filter(Number.isFinite).sort((a, b) => a - b)
  if (!v.length) return console.log(`${label}: no data`)
  const med = v[v.length >> 1]
  const mean = v.reduce((a, b) => a + b, 0) / v.length
  console.log(
    `  ${label.padEnd(22)} n=${v.length} ` +
    `min=${v[0].toFixed(2)} ` +
    `p05=${v[Math.floor(v.length * 0.05)].toFixed(2)} ` +
    `p25=${v[Math.floor(v.length * 0.25)].toFixed(2)} ` +
    `med=${med.toFixed(2)} ` +
    `p75=${v[Math.floor(v.length * 0.75)].toFixed(2)} ` +
    `p95=${v[Math.floor(v.length * 0.95)].toFixed(2)} ` +
    `max=${v[v.length - 1].toFixed(2)} ` +
    `mean=${mean.toFixed(2)}`)
}

const sample = (m, label) => {
  const fields = ['coreX', 'coreY', 'coreStrength', 'coreRadius', 'coreVar', 'coreResid']
  for (const f of fields) {
    const arr = Array.from(m[f] || [])
    stats(arr, `${label}/${f}`)
  }
  // ρ distribution per fix
  const ρ = []
  const cx = m.coreX, cy = m.coreY
  for (let i = 0; i < cx.length; i++) {
    const x = cx[i], y = cy[i]
    if (!Number.isFinite(x)) continue
    ρ.push(Math.hypot(x, y))
  }
  stats(ρ, `${label}/ρ`)
}

const tm = track.thermalModels
console.log(`File: ${path}`)
console.log(`Total fixes: ${track.lat.length}, thermals: ${track.thermals.length}`)
console.log()
for (const m of tm) {
  console.log(`-- ${m.name} --`)
  sample(m, m.name)
  console.log()
}
