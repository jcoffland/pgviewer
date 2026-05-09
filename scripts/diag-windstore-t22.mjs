// Inspect the WindStore population for cosfit vs mean and the lookup
// behavior at T22's fixes for the GXX flight.

import {readFileSync} from 'fs'
import IGCParser       from 'igc-parser'
import {trackFromParsed} from '../src/igc/parser.js'

const path = process.argv[2]
const text = readFileSync(path, 'utf8')
const tr   = trackFromParsed(IGCParser.parse(text, {lenient: true}),
                              path.split('/').pop().replace(/\.igc$/i, ''))

console.log(`${tr.filename}: ${tr.lat.length} fixes, ${tr.thermals.length} thermals`)
const [a, b] = tr.thermals[21]
const tT22Start = tr.t[a], tT22End = tr.t[b]
const altT22Lo = Math.min(...Array.from(tr.ele.slice(a, b + 1)).filter(Number.isFinite))
const altT22Hi = Math.max(...Array.from(tr.ele.slice(a, b + 1)).filter(Number.isFinite))
console.log(`T22: fixes [${a}, ${b}], time [${tT22Start.toFixed(0)}, ${tT22End.toFixed(0)}]s,`)
console.log(`     alt [${altT22Lo.toFixed(0)}, ${altT22Hi.toFixed(0)}]m`)
console.log()

// For each thermal, count how many fixes have finite wind for each model.
// Plus a rough proxy for "WindStore measurements that could affect T22":
// any fix where wind is finite has a measurement nearby per WindStore.
const cm = tr.windModels.find(w => w.name == 'cosfit')
const me = tr.windModels.find(w => w.name == 'mean')
console.log('Per-thermal coverage (% fixes with finite windX):')
console.log('  T#   fixes   timeStart(s)  cosfit   mean   tDiff(s, T22-end)  altMid')
for (let s = 0; s < tr.thermals.length; s++) {
  const [a2, b2] = tr.thermals[s]
  const m = b2 - a2 + 1
  let cn = 0, mn = 0
  for (let i = a2; i <= b2; i++) {
    if (Number.isFinite(cm.windX[i])) cn++
    if (Number.isFinite(me.windX[i])) mn++
  }
  const tStart = tr.t[a2]
  const altMid = tr.ele[(a2 + b2) >> 1]
  const dTimeFromT22 = tT22Start - tr.t[b2]   // seconds before T22 starts
  console.log(`  ${(s + 1).toString().padEnd(4)} ${m.toString().padEnd(7)} ${tStart.toFixed(0).padEnd(13)} ${
    (100 * cn / m).toFixed(0).padStart(4)}%   ${(100 * mn / m).toFixed(0).padStart(4)}%   ${
    dTimeFromT22.toFixed(0).padStart(8)}s            ${altMid.toFixed(0)}m`)
}
console.log()

// Now look outside thermal segments — between thermals — coverage there
// reflects WindStore interpolation reach.
console.log('Inter-thermal segments (between Tn end and Tn+1 start):')
console.log('  prev→next  duration  cosfit%  mean%')
for (let s = 0; s < tr.thermals.length - 1; s++) {
  const aGap = tr.thermals[s][1] + 1
  const bGap = tr.thermals[s + 1][0] - 1
  if (bGap < aGap) continue
  const m = bGap - aGap + 1
  let cn = 0, mn = 0
  for (let i = aGap; i <= bGap; i++) {
    if (Number.isFinite(cm.windX[i])) cn++
    if (Number.isFinite(me.windX[i])) mn++
  }
  const dur = tr.t[bGap] - tr.t[aGap]
  console.log(`  T${s+1}→T${s+2}    ${dur.toFixed(0).padStart(5)}s   ${(100*cn/m).toFixed(0).padStart(4)}%   ${(100*mn/m).toFixed(0).padStart(4)}%`)
}
console.log()

// Total measurements per algo (very rough proxy: count contiguous runs of
// finite wind across the whole track; each run roughly = one WindStore
// measurement's reach).
const countRuns = arr => {
  let runs = 0, finite = 0, lastFinite = false
  for (let i = 0; i < arr.length; i++) {
    if (Number.isFinite(arr[i])) {
      finite++
      if (!lastFinite) runs++
      lastFinite = true
    } else lastFinite = false
  }
  return {runs, finite}
}
const cs = countRuns(cm.windX)
const ms = countRuns(me.windX)
console.log(`Total: cosfit ${cs.finite}/${tr.lat.length} fixes (${cs.runs} runs)`)
console.log(`       mean   ${ms.finite}/${tr.lat.length} fixes (${ms.runs} runs)`)
