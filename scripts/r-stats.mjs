// Per-model R distribution stats. Usage: node /tmp/r-stats.mjs <igc>...
import {readFileSync}     from 'fs'
import IGCParser          from 'igc-parser'
import {trackFromParsed}  from '/home/jcoffland/pgview/src/igc/parser.js'

const pct = (a, p) => {
  if (!a.length) return NaN
  const i = Math.floor((a.length - 1) * p)
  return a[i]
}

const stats = arr => {
  const a = arr.filter(Number.isFinite).slice().sort((x, y) => x - y)
  if (!a.length) return null
  const mean = a.reduce((s, v) => s + v, 0) / a.length
  return {
    n:    a.length,
    min:  a[0],
    p10:  pct(a, 0.10),
    p25:  pct(a, 0.25),
    med:  pct(a, 0.50),
    p75:  pct(a, 0.75),
    p90:  pct(a, 0.90),
    max:  a[a.length - 1],
    mean,
  }
}

const paths  = process.argv.slice(2)
const tracks = paths.map(p => {
  const text = readFileSync(p, 'utf8')
  return trackFromParsed(IGCParser.parse(text, {lenient: true}),
                         p.split('/').pop().replace(/\.igc$/i, ''))
})

const models = tracks[0].thermalModels.map(m => m.name)
console.log(`R-distribution across ${tracks.length} tracks (only fixes inside thermals)\n`)
console.log('  ' + 'model'.padEnd(16) +
            '       n     min    p10    p25    med    p75    p90    max    mean')

for (const name of models) {
  const all = []
  for (const t of tracks) {
    const m = t.thermalModels.find(x => x.name == name)
    if (!m) continue
    for (let s = 0; s < t.thermals.length; s++) {
      const [a, b] = t.thermals[s]
      for (let i = a; i <= b; i++) all.push(m.coreRadius[i])
    }
  }
  const s = stats(all)
  if (!s) {console.log(`  ${name.padEnd(16)}  no data`); continue}
  const f = (v, w = 7) => v.toFixed(1).padStart(w)
  console.log(`  ${name.padEnd(16)}  ${s.n.toString().padStart(6)}  ${f(s.min)}${f(s.p10)}${f(s.p25)}${f(s.med)}${f(s.p75)}${f(s.p90)}${f(s.max)}${f(s.mean)}`)
}
