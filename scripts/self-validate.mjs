// Self-validation: metrics that test a model's internal consistency
// against the SOURCE pilot's own measured lift, no cross-pilot needed.
//
// Usage: node scripts/self-validate.mjs <igc1> [igc2] [...]
//
// Two metrics, both per (model × thermal segment):
//
// 1. Within-segment lift-trajectory r
//    Pearson r between the model's predicted lift w_pred(t) and the
//    pilot's measured netto rate (climb + SINK_CONST) at every fix in
//    the segment, time-ordered.
//      w_pred[i] = W(h_i)·exp(-ρ²/R²)
//    Direct test of "does the model's lift along the actual flight path
//    track what the pilot actually felt?" Catches the case where the
//    pilot is climbing harder but the model says core is moving away
//    AND weakening (impossible physics).
//
// 2. Gradient-direction coherence
//    At each fix, locally fit ∇w in air-frame around the fix, take the
//    unit vector. Compute cos(angle) between that vector and the unit
//    vector pointing from the pilot toward the model's core. Both
//    should point uphill. Reported:
//      - lift²-weighted mean cos(angle)  (1.0 = perfect, 0 = orthogonal,
//        -1 = points away)
//      - fraction of fixes where cos > 0  (sign agreement)
//      - p25/p75 of cos over fixes
//
// Aggregated across all input flights and all thermal segments.

import {readFileSync} from 'fs'
import IGCParser       from 'igc-parser'
import {analyzeTrack} from '../src/analysis/pipeline.js'


const SINK_CONST       = 1.5
const R_EARTH          = 6371000
const WINDOW_HALF      = 10        // ±10 fixes for local plane fit
const MIN_WINDOW_FIXES = 5
const MIN_GRAD_MAG     = 0.005     // m/s/m
const MIN_RHO          = 5         // m; too close to core, direction is noise
const MIN_SEG_FIXES    = 8         // segment needs at least this many fixes for r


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
  let num = 0, dx = 0, dy = 0
  for (let i = 0; i < n; i++) {
    const x = xs[i] - mx, y = ys[i] - my
    num += x * y; dx += x * x; dy += y * y
  }
  const den = Math.sqrt(dx * dy)
  return den == 0 ? null : num / den
}


// Air-frame positions for fixes [a..b] using the given wind series.
// Returns px, py with px[0]=py[0]=0 (relative to a).
const computeAirFramePositions = (track, a, b, wm, cosLat0) => {
  const m  = b - a + 1
  const px = new Float64Array(m)
  const py = new Float64Array(m)
  const wx = wm.windX, wy = wm.windY
  for (let k = 0; k < m - 1; k++) {
    const i  = a + k
    const dt = track.t[i + 1] - track.t[i]
    const gx = (track.lon[i + 1] - track.lon[i]) * cosLat0 * R_EARTH
    const gy = (track.lat[i + 1] - track.lat[i])           * R_EARTH
    const wxMid = 0.5 * ((wx[i] || 0) + (wx[i + 1] || 0))
    const wyMid = 0.5 * ((wy[i] || 0) + (wy[i + 1] || 0))
    px[k + 1] = px[k] + gx - wxMid * dt
    py[k + 1] = py[k] + gy - wyMid * dt
  }
  return {px, py}
}


// Local plane fit. Same shape as the one in gradCore/wharCore. Returns
// gradient [gx, gy] or null if singular.
const fitLocalGradient = (px, py, netto, lo, hi, cx, cy) => {
  let n = 0
  let sX = 0, sY = 0, sXX = 0, sXY = 0, sYY = 0
  let sW = 0, sWX = 0, sWY = 0
  for (let i = lo; i <= hi; i++) {
    const w = netto[i]
    if (!Number.isFinite(w)) continue
    const x = px[i] - cx
    const y = py[i] - cy
    n++
    sX  += x;     sY  += y
    sXX += x*x;   sXY += x*y;   sYY += y*y
    sW  += w;     sWX += w*x;   sWY += w*y
  }
  if (n < 3) return null
  const M = [n, sX, sY, sX, sXX, sXY, sY, sXY, sYY]
  const r = [sW, sWX, sWY]
  for (let p = 0; p < 3; p++) {
    let pi = p, pv = Math.abs(M[p * 3 + p])
    for (let k = p + 1; k < 3; k++) {
      const v = Math.abs(M[k * 3 + p])
      if (pv < v) {pv = v; pi = k}
    }
    if (pv < 1e-9) return null
    if (pi != p) {
      for (let c = 0; c < 3; c++) {
        const t = M[p * 3 + c]
        M[p * 3 + c] = M[pi * 3 + c]
        M[pi * 3 + c] = t
      }
      const t = r[p]; r[p] = r[pi]; r[pi] = t
    }
    const inv = 1 / M[p * 3 + p]
    for (let c = 0; c < 3; c++) M[p * 3 + c] *= inv
    r[p] *= inv
    for (let k = 0; k < 3; k++) {
      if (k == p) continue
      const f = M[k * 3 + p]
      if (f == 0) continue
      for (let c = 0; c < 3; c++) M[k * 3 + c] -= f * M[p * 3 + c]
      r[k] -= f * r[p]
    }
  }
  return [r[1], r[2]]
}


// Score one (track, model) pair. Returns:
//   segR:   array of per-segment Pearson r between predicted and measured lift
//   cosArr: array of per-fix cos(angle) values (already lift²-weighted is
//           done at aggregation; we return raw cos and weight)
//   wtArr:  matching lift² weights
const scoreModel = (track, modelName) => {
  const m = track.thermalModels.find(x => x.name == modelName)
  if (!m) return null
  const windName = modelName.split(' ')[1]
  const wm = track.windModels.find(w => w.name == windName)
  if (!wm) return null

  const lat0    = track.lat[track.lat.length >> 1]
  const cosLat0 = Math.cos(lat0)

  const segR  = []
  const cosArr = []
  const wtArr  = []

  for (const [a, b] of track.thermals) {
    const segLen = b - a + 1
    if (segLen < MIN_SEG_FIXES) continue

    const {px, py} = computeAirFramePositions(track, a, b, wm, cosLat0)

    // Netto rate per fix.
    const netto = new Float64Array(segLen)
    for (let k = 0; k < segLen; k++) {
      const c = track.climb[a + k]
      netto[k] = Number.isFinite(c) ? c + SINK_CONST : NaN
    }

    // Metric 1: predicted vs measured lift across the segment.
    const wPred = [], wMeas = []
    for (let k = 0; k < segLen; k++) {
      const i  = a + k
      const cx = m.coreX[i], cy = m.coreY[i]
      const R  = m.coreRadius[i], W = m.coreStrength[i]
      if (!Number.isFinite(cx) || !Number.isFinite(cy)) continue
      if (!Number.isFinite(R)  || R <= 0)               continue
      if (!Number.isFinite(W))                          continue
      const w = netto[k]
      if (!Number.isFinite(w)) continue
      const pred = W * Math.exp(-(cx * cx + cy * cy) / (R * R))
      wPred.push(pred); wMeas.push(w)
    }
    if (wPred.length >= MIN_SEG_FIXES) {
      const r = pearson(wPred, wMeas)
      if (r != null) segR.push(r)
    }

    // Metric 3: gradient direction vs direction-to-core, per fix.
    for (let k = 0; k < segLen; k++) {
      const i  = a + k
      const cx = m.coreX[i], cy = m.coreY[i]
      if (!Number.isFinite(cx) || !Number.isFinite(cy)) continue
      const w = netto[k]
      if (!Number.isFinite(w) || w <= 0) continue
      const lo = Math.max(0, k - WINDOW_HALF)
      const hi = Math.min(segLen - 1, k + WINDOW_HALF)
      if (hi - lo + 1 < MIN_WINDOW_FIXES) continue
      const g = fitLocalGradient(px, py, netto, lo, hi, px[k], py[k])
      if (!g) continue
      const gmag = Math.hypot(g[0], g[1])
      if (gmag < MIN_GRAD_MAG) continue
      const dmag = Math.hypot(cx, cy)
      if (dmag < MIN_RHO) continue
      // cos(angle) between gradient direction and direction toward core.
      // Both should point uphill: gradient direction points to higher w,
      // direction to core (cx, cy) points to highest w.
      const cosA = (g[0] * cx + g[1] * cy) / (gmag * dmag)
      cosArr.push(cosA)
      wtArr .push(w * w)
    }
  }

  return {segR, cosArr, wtArr}
}


const printSegRTable = (modelStats, label) => {
  console.log(`\n${label}`)
  console.log('  ' + 'model'.padEnd(18) +
              '  nSegs'.padStart(7) +
              '   min'.padStart(8) +
              '   p05'.padStart(8) +
              '   p25'.padStart(8) +
              '   med'.padStart(8) +
              '   p75'.padStart(8) +
              '   max'.padStart(8) +
              ' frac<0'.padStart(8) +
              ' frac>.5'.padStart(9))
  const rows = []
  for (const [m, s] of modelStats) {
    const rs = [...s.segR].sort((a, b) => a - b)
    if (!rs.length) continue
    const n = rs.length
    const pct = p => rs[Math.min(n - 1, Math.max(0, Math.floor(n * p)))]
    let neg = 0, good = 0
    for (const r of rs) {
      if (r < 0) neg++
      if (r > 0.5) good++
    }
    rows.push({
      m, n,
      min: rs[0], p05: pct(0.05), p25: pct(0.25),
      med: pct(0.50), p75: pct(0.75), max: rs[n - 1],
      fracNeg: neg / n, fracGood: good / n,
    })
  }
  rows.sort((a, b) => b.med - a.med)
  for (const s of rows) {
    const fmt = v => v.toFixed(3).padStart(7)
    console.log(`  ${s.m.padEnd(18)} ${s.n.toString().padStart(6)}` +
                ` ${fmt(s.min)} ${fmt(s.p05)} ${fmt(s.p25)} ${fmt(s.med)}` +
                ` ${fmt(s.p75)} ${fmt(s.max)} ${s.fracNeg.toFixed(3).padStart(7)} ${s.fracGood.toFixed(3).padStart(8)}`)
  }
}


const printCosTable = (modelStats, label) => {
  console.log(`\n${label}`)
  console.log('  ' + 'model'.padEnd(18) +
              ' nFixes'.padStart(8) +
              '  wMeanCos'.padStart(11) +
              '  medCos'.padStart(9) +
              '  p25Cos'.padStart(9) +
              '  p75Cos'.padStart(9) +
              '  frac>0'.padStart(9))
  const rows = []
  for (const [m, s] of modelStats) {
    const cs = s.cosArr
    const ws = s.wtArr
    if (!cs.length) continue
    let cw = 0, wt = 0, agree = 0
    for (let i = 0; i < cs.length; i++) {
      cw += ws[i] * cs[i]
      wt += ws[i]
      if (cs[i] > 0) agree++
    }
    const sorted = [...cs].sort((a, b) => a - b)
    const pct = p => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))]
    rows.push({
      m, n: cs.length,
      wMean: cw / wt,
      med: pct(0.5),
      p25: pct(0.25), p75: pct(0.75),
      agree: agree / cs.length,
    })
  }
  rows.sort((a, b) => b.wMean - a.wMean)
  for (const r of rows) {
    const fmt = v => v.toFixed(3).padStart(8)
    const pct = v => (v * 100).toFixed(1).padStart(6) + '%'
    console.log(`  ${r.m.padEnd(18)} ${r.n.toString().padStart(7)} ` +
                ` ${fmt(r.wMean)}  ${fmt(r.med)}  ${fmt(r.p25)}  ${fmt(r.p75)}  ${pct(r.agree)}`)
  }
}


const main = () => {
  const paths = process.argv.slice(2)
  if (!paths.length) {
    console.error('usage: node scripts/self-validate.mjs <igc1> [igc2] [...]')
    process.exit(1)
  }

  const stats = new Map()    // model name → {segR, cosArr, wtArr}
  let modelNames = null

  for (const p of paths) {
    const track = parseFile(p)
    if (!modelNames) modelNames = track.thermalModels.map(m => m.name)
    for (const name of modelNames) {
      const r = scoreModel(track, name)
      if (!r) continue
      if (!stats.has(name)) stats.set(name, {segR: [], cosArr: [], wtArr: []})
      const s = stats.get(name)
      for (const v of r.segR)  s.segR.push(v)
      for (let i = 0; i < r.cosArr.length; i++) {
        s.cosArr.push(r.cosArr[i])
        s.wtArr .push(r.wtArr[i])
      }
    }
  }

  console.log(`Self-validation across ${paths.length} flight(s)`)
  printSegRTable(stats, '1. Within-segment lift-trajectory r (per-thermal Pearson r of W·exp(-ρ²/R²) vs measured netto)')
  printCosTable (stats, '3. Gradient-direction coherence (cos(angle) between local ∇w and direction-to-core; lift²-weighted mean)')
}


main()
