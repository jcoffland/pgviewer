// Encounter-based validation. Tests each thermal model on
// pilot-pilot encounters where two flights happen to be co-located in
// space and time, hence almost certainly in the same air mass.
//
// Usage: node scripts/encounter-validate.mjs <igc1> <igc2> [...]
//
// Encounter = (A_fix i, B_fix j) where horizontal distance ≤ d_space,
// altitude difference ≤ d_alt, |t_A − t_B| ≤ d_time.
//
// Three reports per bucket:
//
//   1. Pilot-pilot lift agreement (no model).
//      Pearson r between A's and B's measured netto rates at the
//      encounter. This is the FLOOR — any model that just said "lift
//      at B = lift at the nearby pilot A" achieves this.
//
//   2. Transfer test, per model.
//      Use A's model to predict the lift at B's air-frame position at
//      the encounter, vs B's measured netto. Computed both directions
//      (A→B and B→A) and pooled. A model that captures the actual air
//      mass should beat the baseline; one that just hugs A's track
//      will degrade quickly as encounter distance grows.
//
//   3. Self-consistency for reference.
//      Pearson r between A's predicted lift at A's own position
//      vs A's measured netto, restricted to fixes that participated
//      in any encounter. Lets us compare "self" to "transfer" on the
//      same population.
//
// Air-frame projection of B's position relative to A:
//   offset_air = (dGround_x − wind_x · Δt, dGround_y − wind_y · Δt)
// Distance from B to A's core (also in air-frame):
//   ρ_B = (coreX − offset_air_x, coreY − offset_air_y)
//   w_pred(B) = W · exp(−|ρ_B|² / R²)

import {readFileSync} from 'fs'
import IGCParser       from 'igc-parser'
import {analyzeTrack} from '../src/analysis/pipeline.js'


const R_EARTH    = 6371000
const SINK_CONST = 1.5

const BUCKETS = [
  {d: 100, alt: 25, dt: 10},
  {d: 200, alt: 25, dt: 30},
  {d: 300, alt: 25, dt: 30},
  {d: 500, alt: 25, dt: 30},
  {d: 500, alt: 25, dt: 60},
]


const parseFile = path => {
  const text   = readFileSync(path, 'utf8')
  const parsed = IGCParser.parse(text, {lenient: true})
  const name   = path.split('/').pop().replace(/\.igc$/i, '')
  return analyzeTrack(parsed, name)
}


const pearson = (xs, ys) => {
  const n = xs.length
  if (n < 3) return null
  let sx = 0, sy = 0
  for (let i = 0; i < n; i++) {sx += xs[i]; sy += ys[i]}
  const mx = sx / n, my = sy / n
  let num = 0, dx2 = 0, dy2 = 0
  for (let i = 0; i < n; i++) {
    const x = xs[i] - mx, y = ys[i] - my
    num += x * y; dx2 += x * x; dy2 += y * y
  }
  const den = Math.sqrt(dx2 * dy2)
  return den == 0 ? null : num / den
}


const quantile = (sorted, q) =>
  sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(sorted.length * q)))]


// Pre-resolve per-track per-model data for fast encounter loop.
const indexTrack = (track) => {
  const modelNames = track.thermalModels.map(m => m.name)
  const models = modelNames.map(name => {
    const m  = track.thermalModels.find(x => x.name == name)
    const wn = name.split(' ')[1]
    const wm = track.windModels.find(w => w.name == wn)
    return {name, coreX: m.coreX, coreY: m.coreY, R: m.coreRadius,
            W: m.coreStrength, windX: wm.windX, windY: wm.windY}
  })
  return {track, models, modelNames}
}


const main = () => {
  const paths = process.argv.slice(2)
  if (!paths.length) {
    console.error('usage: node scripts/encounter-validate.mjs <igc1> [...]')
    process.exit(1)
  }

  console.log(`Loading ${paths.length} flights (incl. thermal model fits)...`)
  const idxs = paths.map(p => {
    const t = parseFile(p)
    return indexTrack(t)
  })
  const modelNames = idxs[0].modelNames

  // Reference latitude.
  let latRef = 0, n = 0
  for (const I of idxs) {latRef += I.track.lat[I.track.lat.length >> 1]; n++}
  latRef /= n
  const cosLatRef = Math.cos(latRef)

  // Per (bucketIdx, modelIdx) accumulators for transfer test.
  // Each entry holds parallel arrays: predicted lift, measured lift, abs residual.
  // srcFixes/dstFixes track DISTINCT (pilot, fix) tuples to expose how
  // much repeated-fix inflation is in the n. Encoded as pilotIdx*1e7 + fixIdx.
  const transfer = []   // [bIdx][mIdx] = {pred:[], meas:[], srcFixes:Set, dstFixes:Set}
  const selfData = []   // [bIdx][mIdx] = {pred:[], meas:[], fixes:Set}
  for (let i = 0; i < BUCKETS.length; i++) {
    transfer.push(modelNames.map(() => ({
      pred: [], meas: [], srcFixes: new Set(), dstFixes: new Set()})))
    selfData.push(modelNames.map(() => ({
      pred: [], meas: [], fixes: new Set()})))
  }
  // Baseline tracks distinct fixes too (per pilot, fix tuple).
  const baseline = BUCKETS.map(() => ({
    wA: [], wB: [], aFixes: new Set(), bFixes: new Set()}))

  const maxDtMs = Math.max(...BUCKETS.map(b => b.dt)) * 1000
  const maxD2   = Math.max(...BUCKETS.map(b => b.d)) ** 2
  const maxAlt  = Math.max(...BUCKETS.map(b => b.alt))

  let nEnc = 0
  for (let ai = 0; ai < idxs.length; ai++) {
    for (let bi = ai + 1; bi < idxs.length; bi++) {
      const A = idxs[ai].track, B = idxs[bi].track
      const aMods = idxs[ai].models, bMods = idxs[bi].models
      let bLo = 0
      for (let i = 0; i < A.lat.length; i++) {
        const tA = A.t[i]
        const cA = A.climb[i]
        if (!Number.isFinite(cA)) continue
        while (bLo < B.lat.length && B.t[bLo] < tA - maxDtMs) bLo++
        for (let j = bLo; j < B.lat.length; j++) {
          const tB = B.t[j]
          if (tB > tA + maxDtMs) break
          const cB = B.climb[j]
          if (!Number.isFinite(cB)) continue
          const dx = (B.lon[j] - A.lon[i]) * cosLatRef * R_EARTH
          const dy = (B.lat[j] - A.lat[i])           * R_EARTH
          const d2 = dx * dx + dy * dy
          if (d2 > maxD2) continue
          const dAlt = Math.abs(B.ele[j] - A.ele[i])
          if (dAlt > maxAlt) continue
          const dt = Math.abs(tB - tA) / 1000
          const dtSec = (tB - tA) / 1000

          const wA = cA + SINK_CONST
          const wB = cB + SINK_CONST

          // Walk every bucket this fix-pair satisfies.
          for (let bIdx = 0; bIdx < BUCKETS.length; bIdx++) {
            const buc = BUCKETS[bIdx]
            if (d2 > buc.d * buc.d) continue
            if (dAlt > buc.alt) continue
            if (dt > buc.dt) continue

            baseline[bIdx].wA.push(wA)
            baseline[bIdx].wB.push(wB)
            const aKey = ai * 1e7 + i
            const bKey = bi * 1e7 + j
            baseline[bIdx].aFixes.add(aKey)
            baseline[bIdx].bFixes.add(bKey)

            for (let m = 0; m < aMods.length; m++) {
              const aM = aMods[m]
              const bM = bMods[m]

              // A's model predicting at B's air-frame position.
              const cxA = aM.coreX[i], cyA = aM.coreY[i]
              const RA  = aM.R[i],     WA  = aM.W[i]
              if (Number.isFinite(cxA) && Number.isFinite(RA) && RA > 0
                  && Number.isFinite(WA)) {
                const wxA = aM.windX[i]
                const wyA = aM.windY[i]
                const offX = dx - (Number.isFinite(wxA) ? wxA : 0) * dtSec
                const offY = dy - (Number.isFinite(wyA) ? wyA : 0) * dtSec
                const ρx = cxA - offX
                const ρy = cyA - offY
                const ρ2 = ρx * ρx + ρy * ρy
                const pred = WA * Math.exp(-ρ2 / (RA * RA))
                transfer[bIdx][m].pred.push(pred)
                transfer[bIdx][m].meas.push(wB)
                transfer[bIdx][m].srcFixes.add(aKey)
                transfer[bIdx][m].dstFixes.add(bKey)
                // self: A predicting at A
                const ρ2s = cxA * cxA + cyA * cyA
                const predS = WA * Math.exp(-ρ2s / (RA * RA))
                selfData[bIdx][m].pred.push(predS)
                selfData[bIdx][m].meas.push(wA)
                selfData[bIdx][m].fixes.add(aKey)
              }

              // B's model predicting at A's air-frame position.
              const cxB = bM.coreX[j], cyB = bM.coreY[j]
              const RB  = bM.R[j],     WB  = bM.W[j]
              if (Number.isFinite(cxB) && Number.isFinite(RB) && RB > 0
                  && Number.isFinite(WB)) {
                const wxB = bM.windX[j]
                const wyB = bM.windY[j]
                const dtSecB = -dtSec
                const offX = -dx - (Number.isFinite(wxB) ? wxB : 0) * dtSecB
                const offY = -dy - (Number.isFinite(wyB) ? wyB : 0) * dtSecB
                const ρx = cxB - offX
                const ρy = cyB - offY
                const ρ2 = ρx * ρx + ρy * ρy
                const pred = WB * Math.exp(-ρ2 / (RB * RB))
                transfer[bIdx][m].pred.push(pred)
                transfer[bIdx][m].meas.push(wA)
                transfer[bIdx][m].srcFixes.add(bKey)
                transfer[bIdx][m].dstFixes.add(aKey)
                const ρ2s = cxB * cxB + cyB * cyB
                const predS = WB * Math.exp(-ρ2s / (RB * RB))
                selfData[bIdx][m].pred.push(predS)
                selfData[bIdx][m].meas.push(wB)
                selfData[bIdx][m].fixes.add(bKey)
              }
            }
            nEnc++
          }
        }
      }
    }
  }

  console.log(`\n${nEnc} encounter fix-pairs (counted once per satisfied bucket).`)

  console.log('\n1. Pilot-pilot lift agreement (no model — sets the floor)')
  console.log('   For each encounter pair (A,B), corr(wA, wB).')
  console.log('   nPairs = encounter (A_fix, B_fix) tuples (each fix can appear in many).')
  console.log('   nFixes = distinct (pilot, fix) tuples that participated.')
  console.log('  ' + 'd_space'.padStart(8) + 'd_alt'.padStart(7) +
              ' d_time'.padStart(8) + '   nPairs'.padStart(11) +
              '   nFixes'.padStart(10) +
              '   pearson r'.padStart(11) +
              '   |Δw| med'.padStart(12) + '  |Δw| p95'.padStart(11))
  for (let i = 0; i < BUCKETS.length; i++) {
    const b = BUCKETS[i]
    const {wA, wB, aFixes, bFixes} = baseline[i]
    const r = pearson(wA, wB)
    const resids = wA.map((v, k) => Math.abs(v - wB[k])).sort((a, b) => a - b)
    const med = resids.length ? quantile(resids, 0.5) : 0
    const p95 = resids.length ? quantile(resids, 0.95) : 0
    const rStr = r != null ? r.toFixed(3) : '   --'
    const nFixes = aFixes.size + bFixes.size
    console.log(`  ${(b.d + 'm').padStart(8)} ${(b.alt + 'm').padStart(7)}` +
                ` ${(b.dt + 's').padStart(7)}   ${wA.length.toString().padStart(8)}` +
                `   ${nFixes.toString().padStart(7)}` +
                `   ${rStr.padStart(8)}   ${med.toFixed(3).padStart(8)}   ${p95.toFixed(3).padStart(8)}`)
  }

  for (let i = 0; i < BUCKETS.length; i++) {
    const b = BUCKETS[i]
    console.log(`\n2. Transfer test @ d=${b.d}m, alt=${b.alt}m, dt=${b.dt}s`)
    console.log("   A's model predicts at B's air-frame position; pooled both directions.")
    console.log("   srcFixes = distinct (pilot, fix) tuples that contributed predictions.")
    console.log("   dstFixes = distinct (pilot, fix) tuples that received predictions.")
    console.log('  ' + 'model'.padEnd(18) +
                '   nPairs'.padStart(10) +
                '  srcFix'.padStart(9) +
                '  dstFix'.padStart(9) +
                '  pearson r'.padStart(11) +
                '  |resid| med'.padStart(13) +
                '  |resid| p95'.padStart(13))
    const rows = []
    for (let m = 0; m < modelNames.length; m++) {
      const {pred, meas, srcFixes, dstFixes} = transfer[i][m]
      if (!pred.length) continue
      const r = pearson(pred, meas)
      const resids = pred.map((v, k) => Math.abs(v - meas[k])).sort((a, b) => a - b)
      const med = quantile(resids, 0.5)
      const p95 = quantile(resids, 0.95)
      rows.push({name: modelNames[m], n: pred.length, src: srcFixes.size,
                 dst: dstFixes.size, r, med, p95})
    }
    rows.sort((a, b) => (b.r ?? -2) - (a.r ?? -2))
    for (const r of rows) {
      const rStr = r.r != null ? r.r.toFixed(3) : '   --'
      console.log(`  ${r.name.padEnd(18)} ${r.n.toString().padStart(8)}` +
                  ` ${r.src.toString().padStart(8)}` +
                  ` ${r.dst.toString().padStart(8)}` +
                  `  ${rStr.padStart(8)}` +
                  `  ${r.med.toFixed(3).padStart(10)}` +
                  `  ${r.p95.toFixed(3).padStart(10)}`)
    }
  }

  // Self-consistency: same population, A predicts at A.
  console.log(`\n3. Self-consistency on encounter participants`)
  console.log("   Same population as transfer test, but A's prediction at A.")
  console.log('   Tighter buckets are subsets of looser ones for the same pilots.')
  for (let i = 0; i < BUCKETS.length; i++) {
    const b = BUCKETS[i]
    console.log(`\n   @ d=${b.d}m, alt=${b.alt}m, dt=${b.dt}s`)
    console.log('  ' + 'model'.padEnd(18) +
                '   nPairs'.padStart(10) +
                '   nFixes'.padStart(10) +
                '  pearson r'.padStart(11) +
                '  |resid| med'.padStart(13) +
                '  |resid| p95'.padStart(13))
    const rows = []
    for (let m = 0; m < modelNames.length; m++) {
      const {pred, meas, fixes} = selfData[i][m]
      if (!pred.length) continue
      const r = pearson(pred, meas)
      const resids = pred.map((v, k) => Math.abs(v - meas[k])).sort((a, b) => a - b)
      const med = quantile(resids, 0.5)
      const p95 = quantile(resids, 0.95)
      rows.push({name: modelNames[m], n: pred.length, fixes: fixes.size, r, med, p95})
    }
    rows.sort((a, b) => (b.r ?? -2) - (a.r ?? -2))
    for (const r of rows) {
      const rStr = r.r != null ? r.r.toFixed(3) : '   --'
      console.log(`  ${r.name.padEnd(18)} ${r.n.toString().padStart(8)}` +
                  ` ${r.fixes.toString().padStart(8)}` +
                  `  ${rStr.padStart(8)}` +
                  `  ${r.med.toFixed(3).padStart(10)}` +
                  `  ${r.p95.toFixed(3).padStart(10)}`)
    }
  }
}


main()
