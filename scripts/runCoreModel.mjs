// Run estimateCore on the reference IGC and dump per-segment stats.
import {readFileSync} from 'fs'
import {parseIgc} from '../src/igc/parser.js'
import {estimateCore} from '../src/igc/coreModel.js'

const text = readFileSync('/mnt/user-data/uploads/2026-04-26-XCT-JCO-01.igc', 'utf-8')
const t0 = performance.now()
const tr = parseIgc(text)  // includes wind estimation already
const tWind = performance.now()
estimateCore(tr)
const tCore = performance.now()
console.log(`parse + wind: ${(tWind - t0).toFixed(0)} ms`)
console.log(`core EKF:     ${(tCore - tWind).toFixed(0)} ms`)
console.log(`fixes:        ${tr.lat.length}`)
console.log(`thermals:     ${tr.thermals.length}`)

let nFinite = 0, nTotal = 0, nThermalFix = 0
for (const seg of tr.thermals) nThermalFix += seg[1] - seg[0] + 1
for (let i = 0; i < tr.lat.length; i++) {
  if (Number.isFinite(tr.coreX[i])) nFinite++
  nTotal++
}
console.log(`coverage:     ${nFinite}/${nThermalFix} thermal fixes (${(100*nFinite/nThermalFix).toFixed(1)}%)`)

console.log('\nPer-segment summary:')
console.log('seg  fixes  meanW   meanR   meanDist  meanCoreVar')
for (let s = 0; s < tr.thermals.length; s++) {
  const [a, b] = tr.thermals[s]
  let n = 0, sumW = 0, sumR = 0, sumD = 0, sumV = 0
  for (let i = a; i <= b; i++) {
    if (!Number.isFinite(tr.coreX[i])) continue
    sumW += tr.coreStrength[i]
    sumR += tr.coreRadius[i]
    sumD += Math.hypot(tr.coreX[i], tr.coreY[i])
    sumV += tr.coreVar[i]
    n++
  }
  if (n == 0) {
    console.log(`${s.toString().padStart(3)}  ${(b-a+1).toString().padStart(5)}  (no usable estimates)`)
    continue
  }
  console.log(`${s.toString().padStart(3)}  ${(b-a+1).toString().padStart(5)}  ${(sumW/n).toFixed(2).padStart(5)}   ${(sumR/n).toFixed(0).padStart(4)}    ${(sumD/n).toFixed(0).padStart(6)}    ${(sumV/n).toFixed(0)}`)
}
