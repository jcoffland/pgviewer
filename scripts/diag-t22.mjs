import {readFileSync} from 'fs'
import IGCParser       from 'igc-parser'
import {trackFromParsed} from '/home/jcoffland/pgview/src/igc/parser.js'

const path = process.argv[2]
const text = readFileSync(path, 'utf8')
const tr   = trackFromParsed(IGCParser.parse(text, {lenient: true}),
                              path.split('/').pop().replace(/\.igc$/i, ''))

console.log(`${tr.filename}: ${tr.lat.length} fixes, ${tr.thermals.length} thermals`)
console.log(`Models: ${tr.thermalModels.map(m => m.name).join(', ')}`)
console.log(`Wind models: ${tr.windModels.map(w => w.name).join(', ')}`)

if (tr.thermals.length < 22) {
  console.log(`No T22 in this track (only ${tr.thermals.length} thermals)`)
  process.exit(0)
}

const [a, b] = tr.thermals[21]   // T22 = index 21
console.log(`\nT22: fixes [${a}, ${b}], ${b-a+1} fixes total`)
console.log(`  alt range: ${tr.ele[a].toFixed(0)}m → ${tr.ele[b].toFixed(0)}m`)
console.log(`  time range: ${b - a}s`)

for (const wm of tr.windModels) {
  let nFinite = 0, nNan = 0
  for (let i = a; i <= b; i++) {
    if (Number.isFinite(wm.windX[i])) nFinite++
    else nNan++
  }
  console.log(`  wind ${wm.name.padEnd(10)}: ${nFinite} finite, ${nNan} NaN ` +
              `(${(100 * nFinite / (b-a+1)).toFixed(0)}% coverage)`)
}

for (const cm of tr.thermalModels) {
  let nFinite = 0
  for (let i = a; i <= b; i++)
    if (Number.isFinite(cm.coreX[i])) nFinite++
  console.log(`  core  ${cm.name.padEnd(14)}: ${nFinite} finite ` +
              `(${(100 * nFinite / (b-a+1)).toFixed(0)}% coverage)`)
}

// Also count total wind measurements across the whole track for each
// algo, since cosfit's circle detector is stricter than mean's.
console.log('\nTotal wind coverage across entire flight:')
for (const wm of tr.windModels) {
  let nFinite = 0
  for (let i = 0; i < tr.lat.length; i++)
    if (Number.isFinite(wm.windX[i])) nFinite++
  console.log(`  ${wm.name.padEnd(10)}: ${nFinite}/${tr.lat.length} fixes have wind ` +
              `(${(100 * nFinite / tr.lat.length).toFixed(0)}%)`)
}
