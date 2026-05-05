// Try several (Q_W, Q_RXY) combinations on the trace segment to see
// which range produces sensible adaptive behavior.
import {readFileSync} from 'fs'
import {parseIgc} from '../src/igc/parser.js'

const text = readFileSync('/mnt/user-data/uploads/2026-04-26-XCT-JCO-01.igc', 'utf-8')

const SWEEPS = [
  [0.001, 0.1 ],  // current (ArduSoar-ish)
  [0.01,  0.3 ],
  [0.05,  0.5 ],
  [0.1,   1.0 ],
  [0.2,   2.0 ],
]

for (const [qw, qr] of SWEEPS) {
  // Patch the module for this run by clearing it from cache and re-importing
  // with overrides. ESM doesn't allow mutation, so monkeypatch the source.
  const moduleSrc = readFileSync('/home/claude/igc-app/src/igc/coreModel.js', 'utf-8')
  const patched = moduleSrc
    .replace(/export const Q_W\s+=\s+\S+/, `export const Q_W = ${qw}`)
    .replace(/export const Q_RXY\s+=\s+\S+/, `export const Q_RXY = ${qr}`)
  const {writeFileSync} = await import('fs')
  writeFileSync('/home/claude/igc-app/src/igc/coreModel.js', patched)
  // Force re-import via dynamic import with cache bust
  const mod = await import(`../src/igc/coreModel.js?v=${qw}_${qr}`)
  writeFileSync('/home/claude/igc-app/src/igc/coreModel.js', moduleSrc)  // restore
  const tr = parseIgc(text)
  mod.estimateCore(tr)
  // Stats: per-segment range of W, range of R, mean dist
  let totW = 0, totR = 0, totD = 0, nSeg = 0
  let wRange = 0, rRange = 0
  for (const [a, b] of tr.thermals) {
    let wMin = Infinity, wMax = -Infinity, rMin = Infinity, rMax = -Infinity
    let n = 0, sumW = 0, sumR = 0, sumD = 0
    for (let i = a; i <= b; i++) {
      if (!Number.isFinite(tr.coreX[i])) continue
      wMin = Math.min(wMin, tr.coreStrength[i])
      wMax = Math.max(wMax, tr.coreStrength[i])
      rMin = Math.min(rMin, tr.coreRadius[i])
      rMax = Math.max(rMax, tr.coreRadius[i])
      sumW += tr.coreStrength[i]; sumR += tr.coreRadius[i]
      sumD += Math.hypot(tr.coreX[i], tr.coreY[i]); n++
    }
    if (n == 0) continue
    totW += sumW / n; totR += sumR / n; totD += sumD / n; nSeg++
    wRange += wMax - wMin
    rRange += rMax - rMin
  }
  console.log(`qw=${qw.toString().padStart(5)} qr=${qr.toString().padStart(4)}  meanW=${(totW/nSeg).toFixed(2)}  meanR=${(totR/nSeg).toFixed(0)}  meanDist=${(totD/nSeg).toFixed(0)}  Wrange=${(wRange/nSeg).toFixed(2)}  Rrange=${(rRange/nSeg).toFixed(0)}`)
}
