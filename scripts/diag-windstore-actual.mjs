// Use the actual estimateWind from production, then trace its
// WindStore via direct inspection.

import {readFileSync} from 'fs'
import IGCParser       from 'igc-parser'
import {trackFromParsed}              from '../src/igc/parser.js'
import {estimateWind}                 from '../src/igc/windModel.js'
import {fitCirclesInSegmentCosfit}    from '../src/igc/cosfitWind.js'
import {fitCirclesInSegmentMean}      from '../src/igc/meanWind.js'

const path = process.argv[2]
const text = readFileSync(path, 'utf8')

// Parse but don't run our pipeline; we want a raw track so we can
// invoke estimateWind ourselves and inspect.
const tr = trackFromParsed(IGCParser.parse(text, {lenient: true}),
                            path.split('/').pop().replace(/\.igc$/i, ''))

const [a22, b22] = tr.thermals[21]
console.log(`T22: fixes [${a22}, ${b22}], time [${tr.t[a22]}, ${tr.t[b22]}]`)

// Print mean windX values across a few T22 fixes (these came from the
// production pipeline that already ran inside trackFromParsed).
const cm = tr.windModels.find(w => w.name == 'cosfit')
const me = tr.windModels.find(w => w.name == 'mean')

console.log()
console.log('Existing track.windModels values at T22 sample fixes:')
console.log('  fix#   t           alt   cosfit              mean')
for (const i of [a22, a22 + 50, a22 + 100, (a22 + b22) >> 1, b22 - 50, b22]) {
  const cx = cm.windX[i], cy = cm.windY[i]
  const mx = me.windX[i], my = me.windY[i]
  console.log(`  ${i.toString().padEnd(6)} ${tr.t[i]}  ${tr.ele[i].toFixed(0)}m  ${
    Number.isFinite(cx) ? `wx=${cx.toFixed(2)} wy=${cy.toFixed(2)}` : 'NaN'.padEnd(15)}     ${
    Number.isFinite(mx) ? `wx=${mx.toFixed(2)} wy=${my.toFixed(2)}` : 'NaN'.padEnd(15)}`)
}

// Look for ALL thermals where mean has measurements but cosfit doesn't,
// and vice versa.
console.log()
console.log('Coverage diff per thermal (% finite windX):')
for (let s = 0; s < tr.thermals.length; s++) {
  const [a, b] = tr.thermals[s]
  let cn = 0, mn = 0
  for (let i = a; i <= b; i++) {
    if (Number.isFinite(cm.windX[i])) cn++
    if (Number.isFinite(me.windX[i])) mn++
  }
  const cPct = (100 * cn / (b - a + 1)).toFixed(0)
  const mPct = (100 * mn / (b - a + 1)).toFixed(0)
  if (cPct != mPct)
    console.log(`  T${(s + 1).toString().padStart(2)}: cosfit=${cPct}% mean=${mPct}%`)
}
