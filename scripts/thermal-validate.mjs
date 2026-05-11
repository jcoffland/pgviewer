// Thermal-bounded cross-pilot validation. For each picked thermal in
// igc/thermals/manifest.json, parse every participating pilot's snippet
// (which already runs all 8 thermal models via trackFromParsed), then
// for every ordered pair (A, B) where B is a cluster member (so B has
// fitted thermal models) walk A's fixes during B's thermal window,
// evaluate B's per-fix model at A's position, and compare the predicted
// lift to A's measured climb + SINK_CONST.
//
// Aggregated outputs per model:
//   - Pooled Pearson r between predicted and actual lift
//   - Mean / RMS absolute residual
//   - Same metrics stratified by ρ (distance from A to B's predicted core)
//
// No filtering by ρ at evaluation time — the report exposes the whole
// distance distribution so we can see how each model degrades from the
// core outward without prejudging the cutoff.
//
// Usage: node scripts/thermal-validate.mjs [--manifest PATH]

import {readFileSync, existsSync} from 'fs'
import {join} from 'path'
import {Worker, isMainThread, parentPort, workerData} from 'worker_threads'
import os from 'os'
import {fileURLToPath} from 'url'


const SINK_CONST     = 1.5
const R_EARTH        = 6371000
const MAX_TIME_GAP_S = 5      // skip A-fix if no B-fix within this gap
const N_WORKERS      = Math.min(32, os.cpus().length)
const DEFAULT_MAN    = 'igc/thermals/manifest.json'

const MODELS = [
  'whar cosfit',
  'atik cosfit',
  'agrad cosfit',
  'pkfit cosfit',
  'parcel cosfit',
  'parband cosfit',
  'naive cosfit',  // floor-reference: core at pilot's own position, R=∞
]

const RHO_BUCKETS = [
  {label: '   0-50m',  min:    0, max:   50},
  {label: '  50-100m', min:   50, max:  100},
  {label: ' 100-200m', min:  100, max:  200},
  {label: ' 200-300m', min:  200, max:  300},
  {label: ' 300-500m', min:  300, max:  500},
  {label: ' 500-1000m',min:  500, max: 1000},
  {label: '1000m+',    min: 1000, max: Infinity},
]


// Online stat accumulator: enough to recover Pearson r, mean, RMS.
const newStat = () => ({
  n: 0, sx: 0, sy: 0, sxx: 0, syy: 0, sxy: 0,
  sresid: 0, sresid2: 0,
})

const accumulate = (s, x, y) => {
  s.n++
  s.sx  += x;     s.sy  += y
  s.sxx += x*x;   s.syy += y*y;  s.sxy += x*y
  const r = Math.abs(x - y)
  s.sresid  += r
  s.sresid2 += r * r
}

const merge = (a, b) => ({
  n:  a.n  + b.n,
  sx: a.sx + b.sx,    sy: a.sy + b.sy,
  sxx: a.sxx + b.sxx, syy: a.syy + b.syy, sxy: a.sxy + b.sxy,
  sresid:  a.sresid  + b.sresid,
  sresid2: a.sresid2 + b.sresid2,
})

const pearson = s => {
  if (s.n < 3) return null
  const mx = s.sx / s.n, my = s.sy / s.n
  const cov = s.sxy / s.n - mx * my
  const vx  = s.sxx / s.n - mx * mx
  const vy  = s.syy / s.n - my * my
  if (vx <= 0 || vy <= 0) return null
  return cov / Math.sqrt(vx * vy)
}


// Bisect helpers on arrays of {t, ...} sorted by t.
const bisectTLeft = (arr, t) => {
  let lo = 0, hi = arr.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (arr[mid].t < t) lo = mid + 1
    else hi = mid
  }
  return lo
}
const bisectTRight = (arr, t) => {
  let lo = 0, hi = arr.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (t < arr[mid].t) hi = mid
    else lo = mid + 1
  }
  return lo
}


// Top-fraction selection of (t, lat, lon) candidates from a flight, used
// as ground-truth proxies for "core was here at time t" in the leave-one-out
// core-distance metric (pass 2).
const TRUTH_TOP_FRAC    = 0.05
const TRUTH_MIN_FIXES   = 20
const TRUTH_MIN_TOP     = 3
const TRUTH_TIME_WIN_S  = 30
const TRUTH_FLOOR_FRAC  = 0.20    // drop the weakest 20% of pooled top-5%


// Process one thermal and return its accumulated stats. Pulled out so
// it can be reused both by the persistent-worker path (called per task
// message) and conceptually for any future single-process mode.
//
// Returns {stats, rawCounts, coreDist}:
//   stats     — coverage-equalized per-model bags (same fixes scored
//               for every model)
//   rawCounts — per-model count of fixes that model COULD have scored
//               independently. Lets us identify which model is
//               responsible when a thermal ends up with 0 equalized
//               samples (the lowest-rawCount model is the culprit).
//   coreDist  — per-model {sum, n} of nearest leave-one-out candidate
//               distances (pass 2: core-position accuracy).
//   selfFit   — per-model {sumSq, n} of coreResid² (pass 3: self-fit
//               RMS). Diagnostic only — gameable via small core
//               offset + W rescaling, so not a ranking metric.
const processThermal = async (thermal, trackFromParsed, IGCParser) => {
  const stats = {}
  const rawCounts = {}
  const coreDist = {}
  const selfFit = {}
  for (const m of MODELS) {
    stats[m] = {overall: newStat(), buckets: RHO_BUCKETS.map(() => newStat())}
    rawCounts[m] = 0
    coreDist[m] = {sum: 0, n: 0}
    selfFit[m] = {sumSq: 0, n: 0}
  }
  {
    // Parse every participating pilot's snippet IGC. trackFromParsed
    // runs all 8 thermal-model fits internally and stamps them onto
    // track.thermalModels.
    const flights = []
    for (const p of thermal.pilots) {
      const igcPath = join(thermal.outDir, `${p.pilotId}.igc`)
      try {
        const text   = readFileSync(igcPath, 'utf8')
        const parsed = IGCParser.parse(text, {lenient: true})
        const track  = trackFromParsed(parsed, p.pilotId)
        flights.push({pilotId: p.pilotId, track,
                      isMember: !!p.isClusterMember})
      } catch (e) {/* skip on parse error */}
    }

    const lat0    = thermal.lat * Math.PI / 180
    const cosLat0 = Math.cos(lat0)

    // Coverage-equalized scoring: for each (B, A, A-fix) tuple, every
    // active model must produce a finite prediction at B's matching
    // fix; otherwise the entire tuple is skipped and no model gets a
    // sample for it. Eliminates the "harder fixes excluded" selection
    // bias where a model that fails more often on difficult cases ends
    // up with a higher apparent score by skipping them.
    const NM = MODELS.length
    const preds = new Float64Array(NM)
    const rhos  = new Float64Array(NM)

    for (const B of flights) {
      if (!B.isMember) continue
      const tB   = B.track.t
      const latB = B.track.lat
      const lonB = B.track.lon
      if (!tB || tB.length < 2) continue

      // Cache per-model array refs and verify the lineup matches MODELS.
      const tms = []
      let allModelsPresent = true
      for (let mi = 0; mi < NM; mi++) {
        const tm = B.track.thermalModels?.[mi]
        if (!tm || tm.name !== MODELS[mi]) {allModelsPresent = false; break}
        tms.push(tm)
      }
      if (!allModelsPresent) continue

      for (const A of flights) {
        if (A === B) continue
        const tA_   = A.track.t
        const latA_ = A.track.lat
        const lonA_ = A.track.lon
        const climbA = A.track.climb
        if (!tA_ || !climbA) continue

        for (let i = 0; i < tA_.length; i++) {
          const tA = tA_[i]
          const w  = climbA[i]
          if (!Number.isFinite(w)) continue

          // Closest B-fix to tA via binary search.
          let lo = 0, hi = tB.length
          while (lo < hi) {
            const mid = (lo + hi) >>> 1
            if (tB[mid] < tA) lo = mid + 1; else hi = mid
          }
          let iB
          if (lo == 0)             iB = 0
          else if (lo == tB.length)iB = tB.length - 1
          else iB = (tA - tB[lo - 1] < tB[lo] - tA) ? lo - 1 : lo
          if (Math.abs(tB[iB] - tA) > MAX_TIME_GAP_S) continue

          // Geographic A↔B offset is model-independent; compute once.
          const dxAB = (lonA_[i] - lonB[iB]) * cosLat0 * R_EARTH
          const dyAB = (latA_[i] - latB[iB]) * R_EARTH

          // First pass: count which models could independently score
          // this fix. Drives the per-model coverage diagnostic.
          for (let mi = 0; mi < NM; mi++) {
            const tm = tms[mi]
            const cX = tm.coreX[iB], cR = tm.coreRadius[iB]
            const cW = tm.coreStrength[iB]
            if (Number.isFinite(cX) && Number.isFinite(cR) && cR > 0
                && Number.isFinite(cW))
              rawCounts[MODELS[mi]]++
          }

          // Second pass: compute every model's prediction. Bail at the
          // first NaN — coverage equalization means one missing model
          // disqualifies the fix for everyone.
          let allValid = true
          for (let mi = 0; mi < NM; mi++) {
            const tm = tms[mi]
            const cX = tm.coreX[iB], cY = tm.coreY[iB]
            const cR = tm.coreRadius[iB], cW = tm.coreStrength[iB]
            if (!Number.isFinite(cX) || !Number.isFinite(cR) || cR <= 0
                || !Number.isFinite(cW)) {allValid = false; break}
            const dxRho = dxAB - cX
            const dyRho = dyAB - cY
            const rho2  = dxRho * dxRho + dyRho * dyRho
            preds[mi] = cW * Math.exp(-Math.sqrt(rho2) / cR)
            rhos [mi] = Math.sqrt(rho2)
          }
          if (!allValid) continue

          const actual = w + SINK_CONST
          for (let mi = 0; mi < NM; mi++) {
            const bag = stats[MODELS[mi]]
            accumulate(bag.overall, preds[mi], actual)
            let bi = RHO_BUCKETS.length - 1
            for (let k = 0; k < RHO_BUCKETS.length; k++) {
              if (rhos[mi] < RHO_BUCKETS[k].max) {bi = k; break}
            }
            accumulate(bag.buckets[bi], preds[mi], actual)
          }
        }
      }
    }

    // ── Pass 2: core-position accuracy via leave-one-out + nearest-candidate ──
    // (1) Per-pilot top-TRUTH_TOP_FRAC by netto: candidate proxies for
    //     "core was here at time t" (where this pilot was climbing
    //     strongly relative to themselves).
    // (2) Pool all surviving fixes across all pilots and drop those
    //     whose netto is below the TRUTH_FLOOR_FRAC-th percentile of
    //     the pool. This removes the "lazy pilot" bias — a pilot
    //     whose entire top-5% sits below the cluster's overall
    //     strength gets filtered out completely. Threshold is fully
    //     adaptive to the cluster (no magic constants).
    const perPilotTop = new Map()
    const pool = []
    for (const F of flights) {
      const climb = F.track.climb
      const tArr  = F.track.t
      const latArr = F.track.lat
      const lonArr = F.track.lon
      if (!climb || !tArr) continue
      const nettos = []
      for (let i = 0; i < climb.length; i++) {
        const c = climb[i]
        if (!Number.isFinite(c)) continue
        nettos.push({i, n: c + SINK_CONST})
      }
      if (nettos.length < TRUTH_MIN_FIXES) continue
      nettos.sort((a, b) => b.n - a.n)
      const cutoff = Math.max(TRUTH_MIN_TOP,
                              Math.floor(nettos.length * TRUTH_TOP_FRAC))
      const cands = []
      for (let k = 0; k < cutoff && k < nettos.length; k++) {
        const {i, n} = nettos[k]
        const cand = {t: tArr[i], lat: latArr[i], lon: lonArr[i], n}
        cands.push(cand)
        pool.push(cand)
      }
      perPilotTop.set(F.pilotId, cands)
    }

    // Apply the floor: drop fixes whose netto is below the
    // TRUTH_FLOOR_FRAC-th percentile of the pool, then re-group by pilot.
    const candidatesByPilot = new Map()
    if (pool.length > 0) {
      const sorted = pool.slice().sort((a, b) => a.n - b.n)
      const floorIdx = Math.floor(sorted.length * TRUTH_FLOOR_FRAC)
      const floorN = sorted[floorIdx].n
      for (const [pid, cands] of perPilotTop) {
        const kept = cands.filter(c => c.n >= floorN)
        if (kept.length == 0) continue
        kept.sort((a, b) => a.t - b.t)
        candidatesByPilot.set(pid, kept)
      }
    }

    // For each cluster-member pilot B, score each model's predicted core
    // against the nearest leave-one-out candidate.
    for (const B of flights) {
      if (!B.isMember) continue
      const tB   = B.track.t
      const latB = B.track.lat
      const lonB = B.track.lon
      if (!tB) continue

      // Build "other-pilot" candidate list, sorted by time.
      const others = []
      for (const [pid, cands] of candidatesByPilot) {
        if (pid === B.pilotId) continue
        for (const c of cands) others.push(c)
      }
      if (!others.length) continue
      others.sort((a, b) => a.t - b.t)

      // Cache thermal-model array refs.
      const tms = []
      let allModelsPresent = true
      for (let mi = 0; mi < NM; mi++) {
        const tm = B.track.thermalModels?.[mi]
        if (!tm || tm.name !== MODELS[mi]) {allModelsPresent = false; break}
        tms.push(tm)
      }
      if (!allModelsPresent) continue

      for (let iB = 0; iB < tB.length; iB++) {
        const tBi = tB[iB]
        const lo = bisectTLeft (others, tBi - TRUTH_TIME_WIN_S)
        const hi = bisectTRight(others, tBi + TRUTH_TIME_WIN_S)
        if (lo >= hi) continue

        for (let mi = 0; mi < NM; mi++) {
          const tm = tms[mi]
          const cX = tm.coreX[iB], cY = tm.coreY[iB]
          if (!Number.isFinite(cX) || !Number.isFinite(cY)) continue

          // Predicted core in lat/lon (B's frame; lat in radians).
          const coreLat = latB[iB] + cY / R_EARTH
          const coreLon = lonB[iB] + cX / (R_EARTH * cosLat0)

          let minD2 = Infinity
          for (let j = lo; j < hi; j++) {
            const c = others[j]
            const dx = (coreLon - c.lon) * cosLat0 * R_EARTH
            const dy = (coreLat - c.lat) * R_EARTH
            const d2 = dx * dx + dy * dy
            if (d2 < minD2) minD2 = d2
          }
          coreDist[MODELS[mi]].sum += Math.sqrt(minD2)
          coreDist[MODELS[mi]].n++
        }
      }
    }

    // ── Pass 3: self-fit residual (diagnostic) ──
    // For every pilot in the cluster, walk every fix and accumulate
    // the squared coreResid per model. The self-fit RMS = sqrt(sumSq/n)
    // measures internal coherence — how well the model's stored
    // (W, R, core position) reproduces the pilot's own measured lift.
    // GAMEABLE: any model can drive this to zero by offsetting the core
    // slightly from the pilot's position and back-computing W to satisfy
    // `W·exp(-dist²/R²) = actual`. So this is NOT a ranking metric;
    // it's a sanity check that the model's parameters are internally
    // self-consistent.
    for (const F of flights) {
      const tms = []
      let allModelsPresent = true
      for (let mi = 0; mi < NM; mi++) {
        const tm = F.track.thermalModels?.[mi]
        if (!tm || tm.name !== MODELS[mi]) {allModelsPresent = false; break}
        tms.push(tm)
      }
      if (!allModelsPresent) continue
      const nFix = F.track.lat.length
      for (let i = 0; i < nFix; i++) {
        for (let mi = 0; mi < NM; mi++) {
          const re = tms[mi].coreResid?.[i]
          if (!Number.isFinite(re)) continue
          selfFit[MODELS[mi]].sumSq += re * re
          selfFit[MODELS[mi]].n++
        }
      }
    }
  }
  return {stats, rawCounts, coreDist, selfFit}
}


// Persistent worker. Loads heavy modules ONCE, then handles many
// per-thermal tasks pushed by the main thread. Amortizes the ESM
// import cost across all assigned thermals instead of paying it
// per chunk.
if (!isMainThread) {
  const {trackFromParsed} = await import('../src/igc/parser.js')
  const IGCParser = (await import('igc-parser')).default
  parentPort.postMessage({type: 'ready'})
  parentPort.on('message', async msg => {
    if (msg.type == 'task') {
      const {stats, rawCounts, coreDist, selfFit} = await processThermal(
        msg.thermal, trackFromParsed, IGCParser)
      parentPort.postMessage({type: 'result', stats, rawCounts, coreDist, selfFit})
    } else if (msg.type == 'done') {
      process.exit(0)
    }
  })
}


// ─── Main thread ─────────────────────────────────────────────────────────
const parseArgs = () => {
  const out = {manifest: DEFAULT_MAN}
  const argv = process.argv.slice(2)
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] == '--manifest') out.manifest = argv[++i]
    else throw new Error(`unknown flag: ${argv[i]}`)
  }
  return out
}


// Spawn a fixed pool of N persistent workers. Maintain a queue of
// thermals; each worker pulls the next task as soon as it's idle.
// Returns {pooled, perThermal}: pooled is the merged across-everything
// stats per model; perThermal is per-thermal stat objects (one per
// thermal, indexed by model name) for distribution analysis.
const runWorkerPool = async thermals => {
  const here  = fileURLToPath(import.meta.url)
  const queue = thermals.slice()
  const pooled = {}
  const pooledCoreDist = {}
  const pooledSelfFit = {}
  for (const m of MODELS) {
    pooled[m] = {overall: newStat(), buckets: RHO_BUCKETS.map(() => newStat())}
    pooledCoreDist[m] = {sum: 0, n: 0}
    pooledSelfFit[m] = {sumSq: 0, n: 0}
  }
  const perThermal = []  // [{thermalId, stats, rawCounts, coreDist}, ...]
  const merge2 = (a, b) => {
    a.overall = merge(a.overall, b.overall)
    for (let i = 0; i < a.buckets.length; i++)
      a.buckets[i] = merge(a.buckets[i], b.buckets[i])
  }
  const nWorkers = Math.min(N_WORKERS, thermals.length)
  return new Promise((resolve, reject) => {
    let liveWorkers = nWorkers
    const dispatch = w => {
      if (queue.length == 0) {w.postMessage({type: 'done'}); return}
      const next = queue.shift()
      w._currentThermalId = next.thermalId
      w.postMessage({type: 'task', thermal: next})
    }
    for (let i = 0; i < nWorkers; i++) {
      const w = new Worker(here)
      w.on('message', msg => {
        if (msg.type == 'ready') return dispatch(w)
        if (msg.type == 'result') {
          perThermal.push({thermalId: w._currentThermalId,
                           stats: msg.stats, rawCounts: msg.rawCounts,
                           coreDist: msg.coreDist, selfFit: msg.selfFit})
          for (const m of MODELS) {
            merge2(pooled[m], msg.stats[m])
            const cd = msg.coreDist?.[m]
            if (cd) {
              pooledCoreDist[m].sum += cd.sum
              pooledCoreDist[m].n   += cd.n
            }
            const sf = msg.selfFit?.[m]
            if (sf) {
              pooledSelfFit[m].sumSq += sf.sumSq
              pooledSelfFit[m].n     += sf.n
            }
          }
          dispatch(w)
        }
      })
      w.on('error', reject)
      w.on('exit', code => {
        if (code != 0) return reject(new Error(`worker exit ${code}`))
        if (--liveWorkers == 0) resolve({pooled, perThermal, pooledCoreDist,
                                          pooledSelfFit})
      })
    }
  })
}


const fmt = (s, w = 8, d = 3) =>
  s == null ? '   --   '.padStart(w) : s.toFixed(d).padStart(w)


const main = async () => {
  const args = parseArgs()
  if (!existsSync(args.manifest)) {
    console.error(`manifest not found: ${args.manifest}`)
    process.exit(1)
  }
  const m = JSON.parse(readFileSync(args.manifest, 'utf8'))
  const thermals = m.picked
  console.log(`Validating ${thermals.length} picked thermals from ${args.manifest}`)
  const t0 = Date.now()

  const {pooled: stats, perThermal, pooledCoreDist, pooledSelfFit} =
    await runWorkerPool(thermals)

  const dt = ((Date.now() - t0) / 1000).toFixed(1)
  console.log(`Done in ${dt}s.\n`)

  // ── Pooled report ──
  console.log('1. Pooled across all 80 thermals (every (B model, A fix) pair):')
  console.log('   ' + 'model'.padEnd(14) +
              '       n'.padStart(11) +
              '   pooled r'.padStart(11) +
              '   meanRes'.padStart(11) +
              '   rmsRes'.padStart(11))
  const rows = MODELS.map(name => {
    const s = stats[name].overall
    return {
      name, n: s.n, r: pearson(s),
      mean: s.n ? s.sresid  / s.n : null,
      rms : s.n ? Math.sqrt(s.sresid2 / s.n) : null,
    }
  })
  rows.sort((a, b) => (b.r ?? -2) - (a.r ?? -2))
  for (const r of rows) {
    console.log(`   ${r.name.padEnd(14)} ${r.n.toString().padStart(8)}` +
                `  ${fmt(r.r)}  ${fmt(r.mean)}  ${fmt(r.rms)}`)
  }

  // ── ρ-stratified report ──
  console.log('\n2. Stratified by ρ (distance from A-fix to B\'s predicted core):')
  const header = 'model'.padEnd(14) +
                 RHO_BUCKETS.map(b => b.label.padStart(10)).join('')
  console.log('\n   Pooled Pearson r per ρ bucket:')
  console.log('   ' + header)
  for (const m of MODELS) {
    const cells = stats[m].buckets.map(s => fmt(pearson(s), 10).padStart(10)).join('')
    console.log(`   ${m.padEnd(14)}${cells}`)
  }

  console.log('\n   Sample count per ρ bucket:')
  console.log('   ' + header)
  for (const m of MODELS) {
    const cells = stats[m].buckets
      .map(s => s.n.toString().padStart(10)).join('')
    console.log(`   ${m.padEnd(14)}${cells}`)
  }

  console.log('\n   RMS |residual| per ρ bucket (m/s):')
  console.log('   ' + header)
  for (const m of MODELS) {
    const cells = stats[m].buckets.map(s => {
      const rms = s.n ? Math.sqrt(s.sresid2 / s.n) : null
      return fmt(rms, 10).padStart(10)
    }).join('')
    console.log(`   ${m.padEnd(14)}${cells}`)
  }

  // ── Coverage diagnostic ──
  // Coverage equalization drops a thermal entirely when *any* model
  // produces zero finite predictions across all (B, A, fix) tuples.
  // Per model, count thermals where it had 0 raw fixes — those are the
  // thermals that model is responsible for disqualifying. Also report
  // mean / min raw-fix counts to spot models that consistently
  // under-cover even when not at zero.
  console.log('\n3. Per-model coverage (independent of equalization):')
  console.log('   nThermals with rawCount==0 = thermals that model alone ' +
              'caused to be dropped.')
  console.log('   ' + 'model'.padEnd(14) +
              '  thermals'.padStart(11) +
              '   nZero'.padStart(8) +
              '   meanRaw'.padStart(11) +
              '   minRaw'.padStart(11) +
              '   medRaw'.padStart(11))
  const covRows = []
  for (const m of MODELS) {
    const counts = perThermal.map(pt => pt.rawCounts[m] || 0)
    counts.sort((a, b) => a - b)
    const nZero = counts.filter(c => c == 0).length
    const total = counts.reduce((a, b) => a + b, 0)
    covRows.push({
      m, n: counts.length, nZero,
      mean: total / counts.length,
      min:  counts[0],
      med:  counts[Math.floor(counts.length / 2)],
    })
  }
  covRows.sort((a, b) => b.nZero - a.nZero)
  for (const r of covRows) {
    console.log(`   ${r.m.padEnd(14)}  ${r.n.toString().padStart(9)}` +
                `  ${r.nZero.toString().padStart(6)}` +
                `  ${r.mean.toFixed(0).padStart(9)}` +
                `  ${r.min.toString().padStart(9)}` +
                `  ${r.med.toString().padStart(9)}`)
  }

  // Identify the thermals that every-model-drops and the ones only some
  // models drop, so we can correlate with thermal characteristics.
  const droppedAll = []
  for (const pt of perThermal) {
    if (MODELS.every(m => (pt.rawCounts[m] || 0) == 0)) {
      droppedAll.push(pt.thermalId)
    }
  }
  console.log(`\n   Thermals dropped by ALL models (no model produced any per-fix wind):`)
  for (const tid of droppedAll) {
    const t = thermals.find(x => x.thermalId == tid)
    if (!t) continue
    console.log(`     ${t.comp}/${t.task}/${tid}  ` +
                `nPilots=${t.nPilotsClimbing}  dur=${t.duration}s  ` +
                `altMean=${t.altMean?.toFixed?.(0)}m`)
  }

  // ── Per-thermal r distribution ──
  // For each thermal, compute Pearson r per model. Coverage equalization
  // means every model has the same n on a given thermal (or zero, in
  // which case all are skipped). Across thermals, the distribution
  // shows how often each model wins, loses, or fails.
  console.log('\n3. Per-thermal Pearson r distribution (one value per ' +
              'thermal, equal weight):')
  console.log('   Coverage-equalized: each fix scored only when every ' +
              'model gives a finite prediction.')
  console.log('   ' + 'model'.padEnd(14) +
              '  nThermals'.padStart(11) +
              '   min'.padStart(8) +
              '   p25'.padStart(8) +
              '   med'.padStart(8) +
              '   p75'.padStart(8) +
              '   max'.padStart(8) +
              '  frac<0'.padStart(9) +
              '  frac>.5'.padStart(10))
  const distRows = []
  for (const m of MODELS) {
    const rs = perThermal
      .map(pt => pearson(pt.stats[m].overall))
      .filter(r => r != null)
      .sort((a, b) => a - b)
    if (!rs.length) {distRows.push({m, n: 0}); continue}
    const pct = q => rs[Math.min(rs.length - 1, Math.floor(rs.length * q))]
    let neg = 0, good = 0
    for (const r of rs) {if (r < 0) neg++; if (r > 0.5) good++}
    distRows.push({
      m, n: rs.length,
      min: rs[0], p25: pct(0.25), med: pct(0.50),
      p75: pct(0.75), max: rs[rs.length - 1],
      fracNeg: neg / rs.length, fracGood: good / rs.length,
    })
  }
  distRows.sort((a, b) => (b.med ?? -2) - (a.med ?? -2))
  for (const r of distRows) {
    if (!r.n) {
      console.log(`   ${r.m.padEnd(14)}  ${'0'.padStart(9)}` +
                  `   --   --   --   --   --     --     --`)
      continue
    }
    console.log(`   ${r.m.padEnd(14)}  ${r.n.toString().padStart(9)}` +
                `  ${fmt(r.min)}  ${fmt(r.p25)}  ${fmt(r.med)}` +
                `  ${fmt(r.p75)}  ${fmt(r.max)}` +
                `   ${(r.fracNeg * 100).toFixed(1).padStart(5)}%` +
                `   ${(r.fracGood * 100).toFixed(1).padStart(5)}%`)
  }

  // ── Pass 2: core-position accuracy ──
  // Distance (m) from each predicted core to the nearest leave-one-out
  // candidate (top-5% high-lift fix from another pilot, within ±30s).
  // Lower = predicted core landed closer to where some other pilot was
  // actually climbing strongly. Robust to multi-core thermals because
  // each real core attracts its own cluster of candidates and we score
  // against the nearest one.
  console.log('\n4. Core-position accuracy (lower = better):')
  console.log('   Distance (m) from predicted core to nearest leave-one-out high-lift fix.')
  console.log('   ' + 'model'.padEnd(14) +
              '       n'.padStart(11) +
              '  pooledMean'.padStart(13) +
              '   pthMin'.padStart(10) +
              '   pthP25'.padStart(10) +
              '   pthMed'.padStart(10) +
              '   pthP75'.padStart(10) +
              '   pthMax'.padStart(10))
  const cdRows = []
  for (const m of MODELS) {
    const pooled = pooledCoreDist[m]
    if (!pooled || pooled.n === 0) {cdRows.push({m, n: 0}); continue}
    const pooledMean = pooled.sum / pooled.n
    const pthMeans = []
    for (const pt of perThermal) {
      const t = pt.coreDist?.[m]
      if (!t || t.n === 0) continue
      pthMeans.push(t.sum / t.n)
    }
    pthMeans.sort((a, b) => a - b)
    const pct = q =>
      pthMeans[Math.min(pthMeans.length - 1, Math.floor(pthMeans.length * q))]
    cdRows.push({
      m, n: pooled.n,
      pooledMean,
      pthMin: pthMeans[0],
      pthP25: pct(0.25),
      pthMed: pct(0.50),
      pthP75: pct(0.75),
      pthMax: pthMeans[pthMeans.length - 1],
    })
  }
  cdRows.sort((a, b) => (a.pooledMean ?? Infinity) - (b.pooledMean ?? Infinity))
  const fmtD = (v, w = 10) =>
    v == null ? '   --   '.padStart(w) : v.toFixed(0).padStart(w)
  for (const r of cdRows) {
    if (!r.n) {
      console.log(`   ${r.m.padEnd(14)}  ${'0'.padStart(9)}` +
                  `   --   --   --   --   --   --`)
      continue
    }
    console.log(`   ${r.m.padEnd(14)}  ${r.n.toString().padStart(9)}` +
                `  ${fmtD(r.pooledMean, 11)}  ${fmtD(r.pthMin)}` +
                `  ${fmtD(r.pthP25)}  ${fmtD(r.pthMed)}` +
                `  ${fmtD(r.pthP75)}  ${fmtD(r.pthMax)}`)
  }

  // ── Pass 3: self-fit RMS (diagnostic) ──
  console.log('\n5. Self-fit RMS (diagnostic — NOT a ranking metric):')
  console.log('   sqrt(mean(coreResid²)) per model. Measures internal coherence;')
  console.log('   gameable by tiny core offset + W rescaling, so low ≠ better.')
  console.log('   ' + 'model'.padEnd(14) +
              '       n'.padStart(11) +
              '   rmsRes'.padStart(10))
  const sfRows = MODELS.map(m => {
    const s = pooledSelfFit[m]
    return {m, n: s.n, rms: s.n ? Math.sqrt(s.sumSq / s.n) : null}
  })
  sfRows.sort((a, b) => (a.rms ?? Infinity) - (b.rms ?? Infinity))
  for (const r of sfRows) {
    const rms = r.rms == null ? '--' : r.rms.toFixed(3)
    console.log(`   ${r.m.padEnd(14)}  ${r.n.toString().padStart(8)}` +
                `  ${rms.padStart(8)}`)
  }
}


if (isMainThread) main().catch(e => {console.error(e); process.exit(1)})
