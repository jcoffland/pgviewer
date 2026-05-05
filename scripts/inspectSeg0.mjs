import {readFileSync} from 'fs'
import {parseIgc} from '../src/igc/parser.js'

const text = readFileSync('/mnt/user-data/uploads/2026-04-26-XCT-JCO-01.igc', 'utf-8')
const tr = parseIgc(text)

// Look at segment 0 — 678 fixes, supposedly a thermal but with reported
// core 595m away. Look at the geometry of the path.
const segIdx = 0
const [a, b] = tr.thermals[segIdx]
console.log(`segment ${segIdx}: fixes ${a}..${b}`)

// Compute pilot ground positions relative to first fix and find the
// bounding box and total path length
const lat = tr.lat, lon = tr.lon
const lat0 = lat[a]
const cosLat0 = Math.cos(lat0)
const RE = 6371000
const xs = [], ys = []
let maxX = -Infinity, minX = Infinity, maxY = -Infinity, minY = Infinity
for (let i = a; i <= b; i++) {
  const x = (lon[i] - lon[a]) * cosLat0 * RE
  const y = (lat[i] - lat0) * RE
  xs.push(x); ys.push(y)
  maxX = Math.max(maxX, x); minX = Math.min(minX, x)
  maxY = Math.max(maxY, y); minY = Math.min(minY, y)
}
console.log(`bounding box: x ${minX.toFixed(0)}..${maxX.toFixed(0)} (${(maxX-minX).toFixed(0)}m), y ${minY.toFixed(0)}..${maxY.toFixed(0)} (${(maxY-minY).toFixed(0)}m)`)

// Also report ele change and total time
console.log(`duration: ${(tr.t[b]-tr.t[a]).toFixed(0)} s`)
console.log(`ele change: ${(tr.ele[b]-tr.ele[a]).toFixed(0)} m`)
console.log(`mean climb: ${((tr.ele[b]-tr.ele[a])/(tr.t[b]-tr.t[a])).toFixed(2)} m/s`)

// What's the path length and how many circles?
let pathLen = 0
for (let i = a + 1; i <= b; i++) {
  const dx = (lon[i] - lon[i-1]) * cosLat0 * RE
  const dy = (lat[i] - lat[i-1]) * RE
  pathLen += Math.hypot(dx, dy)
}
console.log(`path length: ${pathLen.toFixed(0)} m`)

// Sample some climb values to see how variable they are
console.log(`\nclimb samples (every 50 fixes):`)
for (let k = 0; k < b - a; k += 50) {
  const i = a + k
  const cx = (lon[i] - lon[a]) * cosLat0 * RE
  const cy = (lat[i] - lat0) * RE
  console.log(`  fix ${i}: pos (${cx.toFixed(0)}, ${cy.toFixed(0)})  climb=${tr.climb[i].toFixed(2)}  speed=${tr.speed[i].toFixed(1)}`)
}
