// Cross-pilot validation of (wind × thermal) models.
//
// Usage: node scripts/cross-validate.mjs [--r=N] [--window=N] <igc1> <igc2> [...]
//
// --r=N        fixed inclusion radius in meters (overrides per-fix R
//              for the inclusion test only — prediction still uses the
//              model's R for decay)
// --window=N   temporal window in seconds (default 180)
//
// For each pair of pilots (A, B) and each thermal model on A's flight,
// walk B's fixes. A fix is eligible when:
//   - its altitude lies within some segment of A's thermal core line
//   - it lies within R_inc of the core axis at the matching altitude
//     (R_inc = the model's per-fix R, or --r if set)
//   - it occurs within ±TEMPORAL_WINDOW seconds of A's traversal of
//     that altitude
// Prediction uses the Gaussian W = W_core · exp(-d²/R_model²).
//
// Output: per-pair correlations, plus pooled aggregate.

import {readFileSync} from 'fs'
import IGCParser       from 'igc-parser'
import {analyzeTrack} from '../src/analysis/pipeline.js'

const ALT_TOLERANCE   = 25
const MIN_PAIRS       = 10
const PER_SEG_MIN_N   = 10        // minimum matched pairs per segment to score it
const NEARBY_CUTOFF   = 500       // m; recall denominator excludes farther fixes
const RECALL_THRESH   = 0.5       // m/s; minimum climb to count as "lift was here"
const R_EARTH         = 6371000


// CLI parsing: flags first, then positional file paths.
const parseArgs = () => {
  const out = {paths: [], temporalWindow: 180, fixedR: null}
  for (const a of process.argv.slice(2)) {
    const m = /^--([a-z]+)=(.+)$/.exec(a)
    if (m) {
      const k = m[1], v = m[2]
      if (k == 'r')      out.fixedR = parseFloat(v)
      else if (k == 'window') out.temporalWindow = parseFloat(v)
      else throw new Error(`unknown flag: ${a}`)
    } else out.paths.push(a)
  }
  return out
}


const parseFile = path => {
  const text   = readFileSync(path, 'utf8')
  const parsed = IGCParser.parse(text, {lenient: true})
  const name   = path.split('/').pop().replace(/\.igc$/i, '')
  return analyzeTrack(parsed, name)
}


// Build per-thermal records for one model. Each record holds the
// segment's core axis sampled at every fix (with R, W, t, alt) plus
// the segment's altitude bounds for fast eligibility checks.
const buildPredictionSegments = (track, modelName) => {
  const m = track.thermalModels.find(x => x.name == modelName)
  if (!m) return []
  const lat0    = track.lat[track.lat.length >> 1]
  const cosLat0 = Math.cos(lat0)
  const segs = []
  for (let s = 0; s < track.thermals.length; s++) {
    const [a, b] = track.thermals[s]
    const fixes = []
    let altLo = Infinity, altHi = -Infinity
    for (let i = a; i <= b; i++) {
      const cx = m.coreX[i], cy = m.coreY[i]
      const R  = m.coreRadius[i], W = m.coreStrength[i]
      if (!Number.isFinite(cx) || !Number.isFinite(cy)) continue
      if (!Number.isFinite(R)  || !Number.isFinite(W)  || R <= 0) continue
      const altI = track.ele[i]
      if (!Number.isFinite(altI)) continue
      fixes.push({
        t:       track.t[i],
        alt:     altI,
        coreLon: track.lon[i] + cx / (R_EARTH * cosLat0),
        coreLat: track.lat[i] + cy / R_EARTH,
        R, W,
      })
      if (altI < altLo) altLo = altI
      if (altI > altHi) altHi = altI
    }
    if (fixes.length) {
      // Sort by altitude for fast nearest-altitude lookup.
      fixes.sort((p, q) => p.alt - q.alt)
      segs.push({altLo, altHi, fixes, segIdx: s})
    }
  }
  return segs
}


// Find the index of fixes[i] with .alt closest to target. Binary
// search in the alt-sorted list.
const nearestByAlt = (fixes, alt) => {
  let lo = 0, hi = fixes.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (fixes[mid].alt < alt) lo = mid + 1
    else hi = mid
  }
  if (lo == 0) return 0
  if (lo == fixes.length) return lo - 1
  return Math.abs(fixes[lo].alt - alt) < Math.abs(fixes[lo - 1].alt - alt)
       ? lo : lo - 1
}


// Walk trackB's fixes; for each, find a matching A-segment and (if any)
// score the prediction. Returns array of {pred, meas}.
// `temporalWindow` (s) and `fixedR` (m, null = use model's per-fix R)
// are passed through from CLI flags. When `onlyNonCircling` is true,
// fixes where trackB.inCircle[i] is set are skipped — used for the
// A→A self-score where we hold out the circling fixes that drove the
// fit.
const collectPairs = (predSegs, trackB, cosLat0, temporalWindow, fixedR,
                      onlyNonCircling = false) => {
  const out = []
  const inCirc = onlyNonCircling ? trackB.inCircle : null
  for (let i = 0; i < trackB.lat.length; i++) {
    if (inCirc && inCirc[i]) continue
    const altB   = trackB.ele[i]
    const tB     = trackB.t[i]
    const climbB = trackB.climb[i]
    if (!Number.isFinite(climbB) || !Number.isFinite(altB)) continue

    let bestPred = null, bestD = Infinity, bestSeg = -1
    for (const seg of predSegs) {
      if (altB < seg.altLo || altB > seg.altHi) continue
      const k = nearestByAlt(seg.fixes, altB)
      const r = seg.fixes[k]
      if (Math.abs(r.alt - altB) > ALT_TOLERANCE) continue
      if (Math.abs(r.t - tB) > temporalWindow) continue
      const dx = (trackB.lon[i] - r.coreLon) * cosLat0 * R_EARTH
      const dy = (trackB.lat[i] - r.coreLat)             * R_EARTH
      const d  = Math.hypot(dx, dy)
      const Rinc = fixedR != null ? fixedR : r.R
      if (d > Rinc) continue
      const score = d / Rinc
      if (score < bestD) {
        bestD    = score
        bestSeg  = seg.segIdx
        bestPred = r.W * Math.exp(-(d * d) / (r.R * r.R))
      }
    }
    if (bestPred != null) out.push({pred: bestPred, meas: climbB, segIdx: bestSeg})
  }
  return out
}


// Count HIT/MISS for recall measurement. For each fix where the
// pilot is climbing (>climbThresh) AND within `nearbyCutoff` meters
// of any predicted core (any alt, any time), count whether the fix
// is INSIDE some predicted volume (HIT) or only NEARBY (MISS). Fixes
// outside the cutoff entirely are excluded — the model can't be
// expected to predict a thermal it never observed nearby.
//
// Recall = HIT / (HIT + MISS). Higher = model captures more of the
// lift the pilot actually found. `onlyNonCircling` filters the same
// way collectPairs does, for A→A held-out scoring.
const countHitsMisses = (predSegs, trackB, cosLat0, temporalWindow, fixedR,
                         climbThresh, nearbyCutoff, onlyNonCircling = false) => {
  let hit = 0, miss = 0
  const inCirc = onlyNonCircling ? trackB.inCircle : null
  for (let i = 0; i < trackB.lat.length; i++) {
    if (inCirc && inCirc[i]) continue
    const altB   = trackB.ele[i]
    const tB     = trackB.t[i]
    const climbB = trackB.climb[i]
    if (!Number.isFinite(climbB) || !Number.isFinite(altB)) continue
    if (climbB <= climbThresh) continue

    let inside = false, nearby = false
    for (const seg of predSegs) {
      if (altB < seg.altLo || altB > seg.altHi) continue
      const k = nearestByAlt(seg.fixes, altB)
      const r = seg.fixes[k]
      if (Math.abs(r.alt - altB) > ALT_TOLERANCE) continue
      if (Math.abs(r.t - tB) > temporalWindow) continue
      const dx = (trackB.lon[i] - r.coreLon) * cosLat0 * R_EARTH
      const dy = (trackB.lat[i] - r.coreLat)             * R_EARTH
      const d  = Math.hypot(dx, dy)
      if (d < nearbyCutoff) nearby = true
      const Rinc = fixedR != null ? fixedR : r.R
      if (d <= Rinc) {inside = true; break}
    }
    if (inside) hit++
    else if (nearby) miss++
  }
  return {hit, miss}
}


const pearson = pairs => {
  const n = pairs.length
  if (n < MIN_PAIRS) return null
  let sx = 0, sy = 0
  for (const p of pairs) {sx += p.pred; sy += p.meas}
  const mx = sx / n, my = sy / n
  let num = 0, dx2 = 0, dy2 = 0
  for (const p of pairs) {
    const dx = p.pred - mx
    const dy = p.meas - my
    num += dx * dy
    dx2 += dx * dx
    dy2 += dy * dy
  }
  const den = Math.sqrt(dx2 * dy2)
  return den > 0 ? num / den : null
}


// Shuffle the `meas` column against `pred` and recompute Pearson r,
// repeated `iters` times. Returns {mean, std} of the shuffled r's.
// This is the null distribution: the spread we'd see by pure chance
// if predictions had no relation to measurements.
const shuffleNull = (pairs, iters) => {
  const n = pairs.length
  if (n < MIN_PAIRS) return {mean: 0, std: 0}
  const preds = pairs.map(p => p.pred)
  const meas  = pairs.map(p => p.meas)
  const buf   = new Array(n)
  let sum = 0, sumSq = 0
  for (let it = 0; it < iters; it++) {
    // Fisher-Yates shuffle of meas into buf
    for (let i = 0; i < n; i++) buf[i] = meas[i]
    for (let i = n - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1))
      const tmp = buf[i]; buf[i] = buf[j]; buf[j] = tmp
    }
    // Pearson on (preds, buf)
    let sx = 0, sy = 0
    for (let i = 0; i < n; i++) {sx += preds[i]; sy += buf[i]}
    const mx = sx / n, my = sy / n
    let num = 0, dx2 = 0, dy2 = 0
    for (let i = 0; i < n; i++) {
      const dx = preds[i] - mx
      const dy = buf[i]   - my
      num += dx * dy
      dx2 += dx * dx
      dy2 += dy * dy
    }
    const den = Math.sqrt(dx2 * dy2)
    const r = den > 0 ? num / den : 0
    sum += r
    sumSq += r * r
  }
  const mean = sum / iters
  const std  = Math.sqrt(Math.max(0, sumSq / iters - mean * mean))
  return {mean, std}
}


const main = () => {
  const args = parseArgs()
  if (args.paths.length < 2) {
    console.error('usage: node scripts/cross-validate.mjs [--r=N] [--window=N] <igc1> <igc2> [...]')
    process.exit(1)
  }
  const tracks = args.paths.map(parseFile)
  console.log(`Parsed ${tracks.length} tracks`)
  for (const t of tracks)
    console.log(`  ${t.filename}: ${t.lat.length} fixes, ${t.thermals.length} thermals`)
  const rDesc = args.fixedR != null ? `${args.fixedR}m fixed` : 'per-fix R from model'
  console.log(`\nInclusion radius: ${rDesc}`)
  console.log(`Temporal window:  ±${args.temporalWindow}s`)

  const modelNames = tracks[0].thermalModels.map(m => m.name)
  console.log(`\nModels: ${modelNames.join(', ')}\n`)

  const results = []
  const pairsByModel = new Map()
  const pairsBySeg = new Map()
  const selfPairsByModel = new Map()
  // Recall counts: {hit, miss} per model. Hit = climbing fix inside a
  // predicted volume; Miss = climbing fix nearby (within NEARBY_CUTOFF)
  // but outside all predicted volumes. Computed separately for cross
  // (A→B) and self (A→A non-circling).
  const crossHM = new Map()
  const selfHM  = new Map()

  for (const model of modelNames) {
    pairsByModel.set(model, [])
    selfPairsByModel.set(model, [])
    crossHM.set(model, {hit: 0, miss: 0})
    selfHM.set(model,  {hit: 0, miss: 0})
    for (let a = 0; a < tracks.length; a++) {
      const segs = buildPredictionSegments(tracks[a], model)
      if (!segs.length) continue

      // A→A self-score on non-circling fixes.
      const lat0A    = tracks[a].lat[tracks[a].lat.length >> 1]
      const cosLat0A = Math.cos(lat0A)
      const selfPairs = collectPairs(segs, tracks[a], cosLat0A,
                                     args.temporalWindow, args.fixedR, true)
      for (const p of selfPairs) selfPairsByModel.get(model).push(p)
      const sHM = countHitsMisses(segs, tracks[a], cosLat0A,
                                  args.temporalWindow, args.fixedR,
                                  RECALL_THRESH, NEARBY_CUTOFF, true)
      selfHM.get(model).hit  += sHM.hit
      selfHM.get(model).miss += sHM.miss

      for (let b = 0; b < tracks.length; b++) {
        if (a == b) continue
        const trackB  = tracks[b]
        const lat0    = trackB.lat[trackB.lat.length >> 1]
        const cosLat0 = Math.cos(lat0)
        const pairs   = collectPairs(segs, trackB, cosLat0,
                                     args.temporalWindow, args.fixedR)
        const r       = pearson(pairs)
        let meanPred = 0, meanMeas = 0
        for (const p of pairs) {meanPred += p.pred; meanMeas += p.meas}
        if (pairs.length) {meanPred /= pairs.length; meanMeas /= pairs.length}
        results.push({
          model,
          src: tracks[a].filename, dst: tracks[b].filename,
          n: pairs.length, r,
          meanPred, meanMeas,
        })
        for (const p of pairs) {
          pairsByModel.get(model).push(p)
          const key = `${model}|${a}|${p.segIdx}`
          let arr = pairsBySeg.get(key)
          if (!arr) {arr = []; pairsBySeg.set(key, arr)}
          arr.push(p)
        }
        const cHM = countHitsMisses(segs, trackB, cosLat0,
                                    args.temporalWindow, args.fixedR,
                                    RECALL_THRESH, NEARBY_CUTOFF)
        crossHM.get(model).hit  += cHM.hit
        crossHM.get(model).miss += cHM.miss
      }
    }
  }

  // Print sorted by correlation (null at bottom).
  results.sort((a, b) => {
    if (a.r == null && b.r == null) return 0
    if (a.r == null) return 1
    if (b.r == null) return -1
    return b.r - a.r
  })

  console.log('model              src→dst                              n      r     meanPred  meanMeas')
  console.log('-'.repeat(95))
  for (const r of results) {
    const rStr = r.r == null ? '  --  ' : r.r.toFixed(3).padStart(6)
    const arrow = `${r.src}→${r.dst}`.padEnd(40)
    console.log(`${r.model.padEnd(18)} ${arrow}  ${r.n.toString().padStart(4)}  ${rStr}    ${r.meanPred.toFixed(2).padStart(5)}     ${r.meanMeas.toFixed(2).padStart(5)}`)
  }

  // Aggregate: pooled Pearson r across all (predicted, measured)
  // pairs from every flight direction. This treats every pair as one
  // observation regardless of which direction produced it. That's the
  // metric most directly tied to "does this model predict actual
  // climb?" — a small flight pair with high local correlation no
  // longer outweighs a large flight pair with modest correlation.
  console.log('\nAggregate (pooled Pearson r across ALL pairs, regardless of source/dest):')
  console.log('Also: shuffled r is Pearson on the SAME (pred, meas) values after')
  console.log('randomly permuting one column. Repeated 200x; reports mean ± std.')
  console.log('A real signal should be many σ above the shuffled mean.\n')
  const aggPooled = []
  for (const [m, ps] of pairsByModel) {
    const r = pearson(ps)
    const shuf = shuffleNull(ps, 200)
    aggPooled.push({m, n: ps.length, r, shufMean: shuf.mean, shufStd: shuf.std,
                    z: r != null && shuf.std > 0 ? (r - shuf.mean) / shuf.std : null})
  }
  aggPooled.sort((a, b) => {
    if (a.r == null && b.r == null) return 0
    if (a.r == null) return 1
    if (b.r == null) return -1
    return b.r - a.r
  })
  for (const a of aggPooled) {
    const rStr  = a.r == null ? '  --  ' : a.r.toFixed(3).padStart(6)
    const sStr  = `${a.shufMean.toFixed(3).padStart(6)} ± ${a.shufStd.toFixed(3)}`
    const zStr  = a.z == null ? '   --' : a.z.toFixed(1).padStart(5)
    console.log(`  ${a.m.padEnd(18)}  pooled r = ${rStr}   shuf = ${sStr}   z = ${zStr}σ   (n=${a.n.toString().padStart(5)})`)
  }

  // Thermal coverage per model. Two counts:
  //  - "fit": thermals where the model produced any valid coreX/Y
  //    (a non-NaN value somewhere in the segment). Tells us how many
  //    thermals the model COULD predict.
  //  - "scored": thermals where any B-pilot's fix landed inside the
  //    predicted volume and contributed pairs. Bounded above by "fit"
  //    minus any thermals only one pilot flew through.
  const totalThermals = tracks.reduce((s, t) => s + (t.thermals?.length || 0), 0)
  console.log(`\nThermal coverage (out of ${totalThermals} total source thermals across ${tracks.length} flights):`)
  for (const a of aggPooled) {
    // Count thermals with a valid fit.
    let nFit = 0
    for (let ti = 0; ti < tracks.length; ti++) {
      const t = tracks[ti]
      const m = t.thermalModels?.find(x => x.name == a.m)
      if (!m) continue
      for (const [sa, sb] of (t.thermals || [])) {
        let any = false
        for (let i = sa; i <= sb; i++)
          if (Number.isFinite(m.coreX[i])) {any = true; break}
        if (any) nFit++
      }
    }
    // Count thermals that contributed pairs.
    const segs = new Set()
    for (const key of pairsBySeg.keys())
      if (key.startsWith(a.m + '|')) segs.add(key)
    const fitPct    = totalThermals ? (nFit / totalThermals * 100).toFixed(1) : '0.0'
    const scoredPct = totalThermals ? (segs.size / totalThermals * 100).toFixed(1) : '0.0'
    console.log(`  ${a.m.padEnd(18)}  fit ${nFit.toString().padStart(4)} (${fitPct}%)   scored ${segs.size.toString().padStart(4)} (${scoredPct}%)`)
  }

  // Also: mean of per-pair correlations, for comparison.
  console.log('\nAggregate (mean of per-pair Pearson r):')
  const agg = new Map()
  for (const r of results) {
    if (r.r == null) continue
    if (!agg.has(r.model)) agg.set(r.model, [])
    agg.get(r.model).push(r.r)
  }
  const aggRows = [...agg.entries()].map(([m, rs]) => ({
    m, mean: rs.reduce((a, b) => a + b, 0) / rs.length, n: rs.length,
  }))
  aggRows.sort((a, b) => b.mean - a.mean)
  for (const a of aggRows)
    console.log(`  ${a.m.padEnd(18)}  mean r = ${a.mean.toFixed(3)}  (n=${a.n} pairs)`)

  // Per-segment correlation distribution. For each (model, source-flight,
  // thermal-segment), compute Pearson r over all pairs from any B-pilot
  // that matched into it. Show the distribution per model so we can see
  // worst-case behavior — a model with high mean but a long bad tail is
  // risky compared to one with slightly lower mean and tight spread.
  console.log('\nPer-segment correlation distribution per model.')
  console.log(`Filtered to segments with >= ${PER_SEG_MIN_N} matched pairs.`)
  console.log('Columns: nSegs, min, p05, p25, median, p75, max, frac<0, frac>0.5\n')
  const segByModel = new Map()
  for (const [key, ps] of pairsBySeg) {
    if (ps.length < PER_SEG_MIN_N) continue
    const r = pearson(ps)
    if (r == null) continue
    const model = key.split('|')[0]
    let arr = segByModel.get(model)
    if (!arr) {arr = []; segByModel.set(model, arr)}
    arr.push(r)
  }
  const segRows = []
  for (const [m, rs] of segByModel) {
    rs.sort((a, b) => a - b)
    const n = rs.length
    const pct = p => rs[Math.min(n - 1, Math.max(0, Math.floor(n * p)))]
    let neg = 0, good = 0
    for (const r of rs) {
      if (r < 0) neg++
      if (r > 0.5) good++
    }
    segRows.push({
      m, n,
      min: rs[0], p05: pct(0.05), p25: pct(0.25),
      med: pct(0.50), p75: pct(0.75), max: rs[n - 1],
      fracNeg:  neg  / n,
      fracGood: good / n,
    })
  }
  // Sort by the 5th-percentile r — highest p05 = best worst-case tail.
  segRows.sort((a, b) => b.p05 - a.p05)
  console.log('  ' + 'model'.padEnd(18) +
              ' nSegs'.padStart(7) +
              '   min'.padStart(8) +
              '   p05'.padStart(8) +
              '   p25'.padStart(8) +
              '   med'.padStart(8) +
              '   p75'.padStart(8) +
              '   max'.padStart(8) +
              ' frac<0'.padStart(8) +
              ' frac>.5'.padStart(9))
  for (const s of segRows) {
    const fmt = v => v.toFixed(3).padStart(7)
    console.log(`  ${s.m.padEnd(18)} ${s.n.toString().padStart(6)}` +
                ` ${fmt(s.min)} ${fmt(s.p05)} ${fmt(s.p25)} ${fmt(s.med)}` +
                ` ${fmt(s.p75)} ${fmt(s.max)} ${s.fracNeg.toFixed(3).padStart(7)} ${s.fracGood.toFixed(3).padStart(8)}`)
  }
  // Precision at climb thresholds. The thermal predictor claims
  // "rising air everywhere inside this volume during this window."
  // For each B-fix that landed inside a model's claimed volume,
  // check whether the pilot was actually climbing (climb > thresh).
  // Outside the volume the model has no opinion, so we score only
  // inside-volume fixes. This is precision-only — recall is undefined
  // because the model doesn't claim "no lift" anywhere.
  console.log('\nPrecision (fraction of in-volume fixes where pilot is actually climbing):')
  console.log('Per-model precision at multiple climb thresholds.\n')
  const PRECISION_THRESHOLDS = [0, 0.5, 1.0]
  const precRows = []
  for (const [m, ps] of pairsByModel) {
    if (!ps.length) continue
    const row = {m, n: ps.length, prec: {}}
    for (const t of PRECISION_THRESHOLDS) {
      let hits = 0
      for (const p of ps) if (p.meas > t) hits++
      row.prec[t] = hits / ps.length
    }
    precRows.push(row)
  }
  // Sort by precision at the middle threshold (0.5).
  precRows.sort((a, b) => b.prec[0.5] - a.prec[0.5])
  const hdr = '  ' + 'model'.padEnd(18) + '  nFixes' +
              PRECISION_THRESHOLDS.map(t => `   >${t.toFixed(1)} m/s`).join('')
  console.log(hdr)
  for (const r of precRows) {
    const cells = PRECISION_THRESHOLDS.map(t =>
      (r.prec[t] * 100).toFixed(1).padStart(7) + '%').join('  ')
    console.log(`  ${r.m.padEnd(18)} ${r.n.toString().padStart(6)}    ${cells}`)
  }

  // A→A self-score on non-circling fixes. Fitting used only circling
  // fixes; this scores the model on held-out non-circling fixes from
  // the same pilot, restricted to fixes that landed inside the model's
  // predicted volume. Captures how well the model predicts climb when
  // the pilot was in their own predicted thermal but NOT circling
  // (entering, exiting, briefly flying straight). Pooled Pearson r
  // and precision at climb > 0.5 m/s.
  console.log('\nA→A self-score (non-circling fixes inside own predicted volume):')
  const selfRows = []
  for (const [m, ps] of selfPairsByModel) {
    if (!ps.length) {selfRows.push({m, n: 0, r: null, prec: 0}); continue}
    const r = pearson(ps)
    let hits = 0
    for (const p of ps) if (p.meas > 0.5) hits++
    selfRows.push({m, n: ps.length, r, prec: hits / ps.length})
  }
  selfRows.sort((a, b) => (b.r ?? -2) - (a.r ?? -2))
  console.log('  ' + 'model'.padEnd(18) + '  nFixes' + '   pooled r' + '   prec>.5')
  for (const s of selfRows) {
    const rStr = s.r == null ? '   --' : s.r.toFixed(3).padStart(8)
    const pStr = s.n ? (s.prec * 100).toFixed(1).padStart(7) + '%' : '    --'
    console.log(`  ${s.m.padEnd(18)} ${s.n.toString().padStart(6)}    ${rStr}    ${pStr}`)
  }

  // Recall: of all climbing (>0.5 m/s) fixes that were within
  // NEARBY_CUTOFF of any predicted core, what fraction landed inside
  // a predicted volume? Cross = B-pilots, Self = A-pilot non-circling.
  // High recall = model's claimed volume covers the lift the pilot
  // actually found nearby. Low recall = model called many spots wrong.
  console.log(`\nRecall (climb > ${RECALL_THRESH} m/s, within ${NEARBY_CUTOFF}m of any predicted core):`)
  console.log('  ' + 'model'.padEnd(18) +
              '   cross hit'.padStart(13) + '   miss   recall' +
              '       self hit   miss   recall')
  const recallRows = []
  for (const m of modelNames) {
    const c = crossHM.get(m), s = selfHM.get(m)
    const cR = (c.hit + c.miss) ? c.hit / (c.hit + c.miss) : null
    const sR = (s.hit + s.miss) ? s.hit / (s.hit + s.miss) : null
    recallRows.push({m, c, s, cR, sR})
  }
  recallRows.sort((a, b) => (b.cR ?? -1) - (a.cR ?? -1))
  for (const r of recallRows) {
    const cR = r.cR == null ? '   --' : (r.cR * 100).toFixed(1).padStart(6) + '%'
    const sR = r.sR == null ? '   --' : (r.sR * 100).toFixed(1).padStart(6) + '%'
    console.log(`  ${r.m.padEnd(18)}   ${r.c.hit.toString().padStart(7)} ${r.c.miss.toString().padStart(7)}  ${cR}    ${r.s.hit.toString().padStart(7)} ${r.s.miss.toString().padStart(7)}  ${sR}`)
  }
}


main()
