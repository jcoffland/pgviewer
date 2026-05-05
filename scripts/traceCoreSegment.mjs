import {readFileSync} from 'fs'
import {parseIgc} from '../src/igc/parser.js'
import {estimateCore} from '../src/igc/coreModel.js'

const text = readFileSync('/mnt/user-data/uploads/2026-04-26-XCT-JCO-01.igc', 'utf-8')
const tr = parseIgc(text)
estimateCore(tr)

// Pick a smallish thermal: segment 7 (194 fixes, R=98, distance=175)
const segIdx = 7
const [a, b] = tr.thermals[segIdx]
console.log(`segment ${segIdx}: fixes ${a}..${b} (${b - a + 1} fixes)`)
console.log(`fix    climb    W      R      x      y     |dist|`)
for (let i = a; i <= a + 10; i++) {
  console.log(`${i}  ${tr.climb[i].toFixed(2).padStart(5)}  ${tr.coreStrength[i].toFixed(2).padStart(5)}  ${tr.coreRadius[i].toFixed(0).padStart(4)}  ${tr.coreX[i].toFixed(0).padStart(5)}  ${tr.coreY[i].toFixed(0).padStart(5)}  ${Math.hypot(tr.coreX[i], tr.coreY[i]).toFixed(0).padStart(5)}`)
}
console.log('...')
for (let i = b - 5; i <= b; i++) {
  console.log(`${i}  ${tr.climb[i].toFixed(2).padStart(5)}  ${tr.coreStrength[i].toFixed(2).padStart(5)}  ${tr.coreRadius[i].toFixed(0).padStart(4)}  ${tr.coreX[i].toFixed(0).padStart(5)}  ${tr.coreY[i].toFixed(0).padStart(5)}  ${Math.hypot(tr.coreX[i], tr.coreY[i]).toFixed(0).padStart(5)}`)
}

// Check climb statistics for the segment
let cMax = -Infinity, cMin = Infinity, cSum = 0
for (let i = a; i <= b; i++) {
  cMax = Math.max(cMax, tr.climb[i])
  cMin = Math.min(cMin, tr.climb[i])
  cSum += tr.climb[i]
}
console.log(`\nclimb stats: min=${cMin.toFixed(2)}  max=${cMax.toFixed(2)}  mean=${(cSum/(b-a+1)).toFixed(2)}`)
