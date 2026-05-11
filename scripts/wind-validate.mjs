// Absolute-accuracy estimation for wind models, using two independent
// signals from the existing snippet dataset:
//
// Test 1 — cross-pilot disagreement (within a thermal).
//   Two different cluster members in the same thermal at the same
//   moment must be in the same air mass → the true wind is identical.
//   For each pair (A, B) and each model, sample at SAMPLE_DT_S
//   intervals along A's fixes; align with B's closest fix; compute
//   |wind_A − wind_B|. Pairwise RMS across all samples is √2 × single-
//   pilot RMS error (assuming independent errors). Reports the implied
//   single-pilot σ per model in m/s.
//
// Test 2 — same-pilot temporal stability (across consecutive thermals).
//   The same pilot's wind estimate from two thermals close in time
//   should be similar (true wind drifts slowly). For each pilot, sort
//   their cluster-member appearances by time, find consecutive pairs
//   within MAX_GAP_S, compute mean-wind difference per model.
//
// Both tests give an empirical floor on absolute wind error without
// needing an external reference. Together they bracket the true error:
// Test 1's "cross-pilot RMS / √2" assumes pilots' errors are
// independent (probably overlapping in correlated ways → underestimate);
// Test 2's "same-pilot consecutive-thermal Δ" assumes wind doesn't
// shift much in MAX_GAP_S minutes (probably some real drift →
// overestimate). The truth is somewhere between.

import {readFileSync, existsSync} from 'fs'
import {join} from 'path'
import {Worker, isMainThread, parentPort} from 'worker_threads'
import os from 'os'
import {fileURLToPath} from 'url'


const R_EARTH        = 6371000
const SAMPLE_DT_S    = 15      // step along A's fixes in Test 1
const MAX_TIME_GAP_S = 15      // pilot-to-pilot fix alignment window
const MAX_HORIZ_M    = 50      // pair must be within this horizontally
const MAX_ALT_M      = 25      // pair must be within this in altitude
const TEST2_MAX_GAP_S = 30 * 60 // pilot's same-day consecutive thermals
const N_WORKERS      = Math.min(32, os.cpus().length)
const DEFAULT_MAN    = 'igc/thermals/manifest.json'

// Wind algo names — match track.windModels[i].name. Validator runs
// the full set of WindModel subclasses (production + diagnostic) so
// it can cross-compare every algorithm in one pass; the production
// pipeline only runs cosfit by default.
const MODELS = ['cosfit', 'vfit', 'mean', 'resampled']


// ─── Worker code path ────────────────────────────────────────────────────
const processThermal = async (thermal, analyzeTrack, IGCParser) => {
  // Test 1 accumulator. Per model, track:
  //   sumD2     — sum of |Δw|² (vector difference, the composite metric)
  //   sumDmag2  — sum of (|w_A| − |w_B|)² (magnitude disagreement)
  //   sumAng2   — sum of angle(w_A, w_B)² in radians (direction disagreement)
  //   n         — total pairs
  const t1 = {}
  for (const m of MODELS)
    t1[m] = {sumD2: 0, sumDmag2: 0, sumAng2: 0, n: 0}
  // Test 2 raw data: per-pilot mean wind for this thermal, per model.
  const pilotMeans = []

  // Parse cluster members only — they're the ones with fitted wind.
  const flights = []
  for (const p of thermal.pilots) {
    if (!p.isClusterMember) continue
    const igcPath = join(thermal.outDir, `${p.pilotId}.igc`)
    if (!existsSync(igcPath)) continue
    try {
      const text   = readFileSync(igcPath, 'utf8')
      const parsed = IGCParser.parse(text, {lenient: true})
      const track  = analyzeTrack(parsed, p.pilotId)
      flights.push({pilotId: p.pilotId, track})
    } catch (e) {/* skip */}
  }

  // ── Test 1: pairwise cross-pilot disagreement, spatially tight.
  // For each A-fix sampled at SAMPLE_DT_S intervals, scan EVERY B-fix
  // within ±MAX_TIME_GAP_S. Each (A, B) pair that's also within
  // MAX_HORIZ_M horizontally and MAX_ALT_M in altitude contributes a
  // comparison sample. This trades temporal coincidence (was ±5s) for
  // spatial co-location (≤150m / ≤50m) — wind is stable on 30s scales
  // but varies meaningfully over hundreds of meters, so spatial
  // tightness is the more important constraint.
  for (let ai = 0; ai < flights.length; ai++) {
    const A = flights[ai]
    const tA_ = A.track.t
    const latA = A.track.lat, lonA = A.track.lon, eleA = A.track.ele
    if (!tA_) continue
    const cosLat0 = Math.cos(latA[latA.length >> 1])
    for (let bi = ai + 1; bi < flights.length; bi++) {
      const B = flights[bi]
      const tB = B.track.t
      const latB = B.track.lat, lonB = B.track.lon, eleB = B.track.ele
      if (!tB) continue

      let lastT = -Infinity
      for (let i = 0; i < tA_.length; i++) {
        const tA = tA_[i]
        if (tA - lastT < SAMPLE_DT_S) continue
        lastT = tA

        // Binary-search the start of B's window: first j with tB[j] ≥ tA - W
        let jStart = 0, hi = tB.length
        while (jStart < hi) {
          const mid = (jStart + hi) >>> 1
          if (tB[mid] < tA - MAX_TIME_GAP_S) jStart = mid + 1; else hi = mid
        }

        for (let j = jStart; j < tB.length; j++) {
          if (tB[j] > tA + MAX_TIME_GAP_S) break
          // Spatial filter: horizontal distance and altitude difference.
          const dx = (lonB[j] - lonA[i]) * cosLat0 * R_EARTH
          const dy = (latB[j] - latA[i]) * R_EARTH
          if (dx * dx + dy * dy > MAX_HORIZ_M * MAX_HORIZ_M) continue
          if (Math.abs(eleB[j] - eleA[i]) > MAX_ALT_M) continue

          for (let mi = 0; mi < MODELS.length; mi++) {
            const wmA = A.track.windModels?.[mi]
            const wmB = B.track.windModels?.[mi]
            if (!wmA || !wmB || wmA.name !== MODELS[mi]) continue
            const wxA = wmA.windX[i], wyA = wmA.windY[i]
            const wxB = wmB.windX[j], wyB = wmB.windY[j]
            if (!Number.isFinite(wxA) || !Number.isFinite(wxB)) continue
            const dwx = wxA - wxB, dwy = wyA - wyB
            const magA = Math.hypot(wxA, wyA)
            const magB = Math.hypot(wxB, wyB)
            const dmag = magA - magB
            const bag = t1[MODELS[mi]]
            bag.sumD2    += dwx * dwx + dwy * dwy
            bag.sumDmag2 += dmag * dmag
            if (magA > 1e-3 && magB > 1e-3) {
              const cosA = Math.max(-1, Math.min(1,
                (wxA * wxB + wyA * wyB) / (magA * magB)))
              const ang = Math.acos(cosA)
              bag.sumAng2 += ang * ang
            }
            bag.n++
          }
        }
      }
    }
  }

  // ── Test 3 data: per-model cross-pilot consensus at sampled moments.
  // For each sample anchor (every SAMPLE_DT_S along an arbitrary pilot's
  // timeline), find each pilot's matching fix; compute mean wind across
  // pilots per model. We return the consensus vectors so the main thread
  // can compute pairwise model-vs-model RMS across all sampled moments.
  const consensusSamples = []
  if (flights.length >= 2) {
    const A = flights[0]
    const tA_ = A.track.t
    let lastT = -Infinity
    for (let i = 0; i < tA_.length; i++) {
      const t = tA_[i]
      if (t - lastT < SAMPLE_DT_S) continue
      lastT = t
      const perModel = {}
      for (let mi = 0; mi < MODELS.length; mi++) {
        let sx = 0, sy = 0, n = 0
        for (const F of flights) {
          const wm = F.track.windModels?.[mi]
          if (!wm || wm.name !== MODELS[mi]) continue
          // Closest fix in F to time t.
          const tF = F.track.t
          let lo = 0, hi = tF.length
          while (lo < hi) {
            const mid = (lo + hi) >>> 1
            if (tF[mid] < t) lo = mid + 1; else hi = mid
          }
          let iF
          if (lo == 0)             iF = 0
          else if (lo == tF.length)iF = tF.length - 1
          else iF = (t - tF[lo - 1] < tF[lo] - t) ? lo - 1 : lo
          if (Math.abs(tF[iF] - t) > MAX_TIME_GAP_S) continue
          const wx = wm.windX[iF], wy = wm.windY[iF]
          if (!Number.isFinite(wx)) continue
          sx += wx; sy += wy; n++
        }
        if (n) perModel[MODELS[mi]] = {x: sx / n, y: sy / n, n}
      }
      consensusSamples.push(perModel)
    }
  }

  // ── Test 2 data: per-pilot mean wind in this thermal.
  for (const F of flights) {
    const t = F.track.t
    if (!t || !t.length) continue
    let sumT = 0, sumAlt = 0, nT = 0
    for (let i = 0; i < t.length; i++) {
      sumT += t[i]
      sumAlt += F.track.ele[i]
      nT++
    }
    const midTime = sumT / nT
    const midAlt  = sumAlt / nT
    const means = {}
    for (let mi = 0; mi < MODELS.length; mi++) {
      const wm = F.track.windModels?.[mi]
      if (!wm || wm.name !== MODELS[mi]) continue
      let sx = 0, sy = 0, n = 0
      for (let i = 0; i < wm.windX.length; i++) {
        const wx = wm.windX[i]
        if (!Number.isFinite(wx)) continue
        sx += wx
        sy += wm.windY[i]
        n++
      }
      if (n) means[MODELS[mi]] = {x: sx / n, y: sy / n, n}
    }
    pilotMeans.push({pilotId: F.pilotId, midTime, midAlt, means})
  }

  return {t1, pilotMeans, consensusSamples}
}


if (!isMainThread) {
  const {analyzeTrack} = await import('../src/analysis/pipeline.js')
  const {CosfitModel}    = await import('../src/wind/cosfit.js')
  const {VfitModel}      = await import('../src/wind/vfit.js')
  const {MeanModel}      = await import('../src/wind/mean.js')
  const {ResampledModel} = await import('../src/wind/resampled.js')
  const IGCParser = (await import('igc-parser')).default

  // Bind every kept wind subclass into the pipeline so the validator
  // sees a full track.windModels[] to compare across.
  const windFactories = [
    t => new CosfitModel(t),
    t => new VfitModel(t),
    t => new MeanModel(t),
    t => new ResampledModel(t),
  ]
  const analyzeAllWinds = (parsed, name) =>
    analyzeTrack(parsed, name, {windModels: windFactories})

  parentPort.postMessage({type: 'ready'})
  parentPort.on('message', async msg => {
    if (msg.type == 'task') {
      const r = await processThermal(msg.thermal, analyzeAllWinds, IGCParser)
      parentPort.postMessage({type: 'result', ...r})
    } else if (msg.type == 'done') {
      process.exit(0)
    }
  })
}


// ─── Main thread ─────────────────────────────────────────────────────────
const runWorkerPool = async thermals => {
  const here  = fileURLToPath(import.meta.url)
  const queue = thermals.slice()
  const t1Pooled = {}
  for (const m of MODELS)
    t1Pooled[m] = {sumD2: 0, sumDmag2: 0, sumAng2: 0, n: 0}
  const allPilotMeans = []
  const allConsensus  = []

  const nWorkers = Math.min(N_WORKERS, thermals.length)
  return new Promise((resolve, reject) => {
    let liveWorkers = nWorkers
    const dispatch = w => {
      if (queue.length == 0) {w.postMessage({type: 'done'}); return}
      w.postMessage({type: 'task', thermal: queue.shift()})
    }
    for (let i = 0; i < nWorkers; i++) {
      const w = new Worker(here)
      w.on('message', msg => {
        if (msg.type == 'ready') return dispatch(w)
        if (msg.type == 'result') {
          for (const m of MODELS) {
            t1Pooled[m].sumD2    += msg.t1[m].sumD2
            t1Pooled[m].sumDmag2 += msg.t1[m].sumDmag2
            t1Pooled[m].sumAng2  += msg.t1[m].sumAng2
            t1Pooled[m].n        += msg.t1[m].n
          }
          for (const pm of msg.pilotMeans) allPilotMeans.push(pm)
          for (const cs of msg.consensusSamples) allConsensus.push(cs)
          dispatch(w)
        }
      })
      w.on('error', reject)
      w.on('exit', code => {
        if (code != 0) return reject(new Error(`worker exit ${code}`))
        if (--liveWorkers == 0) resolve({t1Pooled, allPilotMeans, allConsensus})
      })
    }
  })
}


const fmt = v => v == null ? '   --   ' : v.toFixed(3).padStart(8)


const main = async () => {
  const path = process.argv[2] || DEFAULT_MAN
  if (!existsSync(path)) {
    console.error(`manifest not found: ${path}`)
    process.exit(1)
  }
  const m = JSON.parse(readFileSync(path, 'utf8'))
  const thermals = m.picked
  console.log(`Wind validation across ${thermals.length} thermals from ${path}`)
  const t0 = Date.now()
  const {t1Pooled, allPilotMeans, allConsensus} = await runWorkerPool(thermals)
  const dt = ((Date.now() - t0) / 1000).toFixed(1)
  console.log(`Done in ${dt}s.\n`)

  // ── Test 1 report ──
  console.log('1. Cross-pilot disagreement at coincident time/altitude')
  console.log('   (two pilots in same airmass at same instant should agree;')
  console.log('    pairRMS / √2 ≈ single-pilot σ assuming independent errors)')
  console.log('   Magnitude and angular disagreement reported separately to')
  console.log('   avoid conflating direction error with magnitude error.\n')
  const sqrt2 = Math.sqrt(2)
  console.log('   ' + 'model'.padEnd(14) +
              '       n'.padStart(11) +
              '   |Δw| σ m/s'.padStart(14) +
              '   |Δmag| σ m/s'.padStart(16) +
              '   ang σ deg'.padStart(13))
  const rows1 = MODELS.map(m => {
    const s = t1Pooled[m]
    if (!s.n) return {m, n: 0}
    const vec = Math.sqrt(s.sumD2    / s.n) / sqrt2
    const mag = Math.sqrt(s.sumDmag2 / s.n) / sqrt2
    const ang = Math.sqrt(s.sumAng2  / s.n) / sqrt2 * 180 / Math.PI
    return {m, n: s.n, vec, mag, ang}
  })
  rows1.sort((a, b) => (a.vec ?? +Infinity) - (b.vec ?? +Infinity))
  for (const r of rows1) {
    if (!r.n) {console.log(`   ${r.m.padEnd(14)} ${'0'.padStart(8)}`); continue}
    console.log(`   ${r.m.padEnd(14)} ${r.n.toString().padStart(8)}` +
                `      ${fmt(r.vec)}` +
                `        ${fmt(r.mag)}` +
                `      ${r.ang.toFixed(1).padStart(7)}`)
  }

  // ── Test 2 ──
  // Group by pilotId, sort by midTime, find consecutive pairs within
  // TEST2_MAX_GAP_S, compute |Δwind| per model.
  const byPilot = new Map()
  for (const pm of allPilotMeans) {
    if (!byPilot.has(pm.pilotId)) byPilot.set(pm.pilotId, [])
    byPilot.get(pm.pilotId).push(pm)
  }
  const t2Sums = {}
  for (const m of MODELS) t2Sums[m] = {sumD2: 0, n: 0}
  let nPairs = 0
  for (const list of byPilot.values()) {
    list.sort((a, b) => a.midTime - b.midTime)
    for (let i = 0; i + 1 < list.length; i++) {
      const A = list[i], B = list[i + 1]
      if (B.midTime - A.midTime > TEST2_MAX_GAP_S) continue
      nPairs++
      for (const m of MODELS) {
        const wA = A.means[m], wB = B.means[m]
        if (!wA || !wB) continue
        const dx = wA.x - wB.x, dy = wA.y - wB.y
        t2Sums[m].sumD2 += dx * dx + dy * dy
        t2Sums[m].n++
      }
    }
  }
  console.log(`\n2. Same-pilot stability across consecutive thermals`)
  console.log(`   (${nPairs} consecutive pairs within ${TEST2_MAX_GAP_S / 60} min;`)
  console.log(`    mean-wind Δ between thermals = wind drift + estimator noise)`)
  console.log('   ' + 'model'.padEnd(14) +
              '       n'.padStart(11) +
              '   ΔRMS m/s'.padStart(13))
  const rows2 = MODELS.map(m => {
    const s = t2Sums[m]
    const rms = s.n ? Math.sqrt(s.sumD2 / s.n) : null
    return {m, n: s.n, rms}
  })
  rows2.sort((a, b) => (a.rms ?? +Infinity) - (b.rms ?? +Infinity))
  for (const r of rows2) {
    console.log(`   ${r.m.padEnd(14)} ${r.n.toString().padStart(8)}` +
                `        ${fmt(r.rms)}`)
  }

  // ── Test 3: per-model magnitude + cross-model bias breakdown ──
  // The vector |Δw| metric used previously conflates magnitude and
  // direction error. Here we break them apart so a model that, say,
  // smooths toward zero magnitude shows up clearly.
  console.log(`\n3. Per-model wind characterization`)
  console.log(`   (each cell = mean across ${allConsensus.length} sampled moments)`)

  // Per-model mean magnitude across all sampled moments. A model that
  // systematically estimates wind smaller (e.g. via excess smoothing
  // toward zero) will show up here as a smaller mean.
  console.log('\n   Mean reported wind magnitude per model (m/s):')
  const magRows = []
  for (const m of MODELS) {
    let sum = 0, n = 0
    for (const sample of allConsensus) {
      const c = sample[m]
      if (!c) continue
      sum += Math.hypot(c.x, c.y)
      n++
    }
    magRows.push({m, magMean: n ? sum / n : null, n})
  }
  magRows.sort((a, b) => (b.magMean ?? -1) - (a.magMean ?? -1))
  console.log('   ' + 'model'.padEnd(14) + '       n'.padStart(11) +
              '   mean |w| (m/s)'.padStart(20))
  for (const r of magRows) {
    console.log(`   ${r.m.padEnd(14)} ${r.n.toString().padStart(8)}` +
                `         ${fmt(r.magMean)}`)
  }

  // Pairwise cross-model: signed magnitude difference, RMS angular
  // difference. Magnitude is a single signed scalar (mean of |w_M1|−|w_M2|);
  // a row of all-positive values means M1 estimates larger magnitudes than
  // every other model. Angular difference is RMS in degrees.
  const pairMagSum = {}
  const pairAngSqSum = {}
  const pairN = {}
  for (const m1 of MODELS) {
    pairMagSum[m1] = {}
    pairAngSqSum[m1] = {}
    pairN[m1] = {}
    for (const m2 of MODELS) {
      pairMagSum[m1][m2] = 0
      pairAngSqSum[m1][m2] = 0
      pairN[m1][m2] = 0
    }
  }
  for (const sample of allConsensus) {
    for (const m1 of MODELS) {
      const c1 = sample[m1]
      if (!c1) continue
      const mag1 = Math.hypot(c1.x, c1.y)
      for (const m2 of MODELS) {
        const c2 = sample[m2]
        if (!c2) continue
        const mag2 = Math.hypot(c2.x, c2.y)
        pairMagSum[m1][m2] += mag1 - mag2
        if (mag1 > 1e-3 && mag2 > 1e-3) {
          const cosA = Math.max(-1, Math.min(1,
            (c1.x * c2.x + c1.y * c2.y) / (mag1 * mag2)))
          const ang = Math.acos(cosA)
          pairAngSqSum[m1][m2] += ang * ang
        }
        pairN[m1][m2]++
      }
    }
  }
  // Magnitude-difference matrix: signed mean(|w_row| − |w_col|).
  console.log('\n   Mean magnitude difference (m/s): row − col')
  console.log('   positive = row estimates LARGER magnitudes than col\n')
  const colWidth = 11
  const shorten = m => m.slice(0, colWidth - 1)
  console.log('   ' + ''.padEnd(11) +
              MODELS.map(m => shorten(m).padStart(colWidth)).join(''))
  for (const m1 of MODELS) {
    let row = '   ' + m1.padEnd(11)
    for (const m2 of MODELS) {
      const n = pairN[m1][m2]
      const v = n ? pairMagSum[m1][m2] / n : null
      const cell = (m1 == m2) ? '   --' :
        (v == null ? '   --' : (v >= 0 ? '+' : '') + v.toFixed(2))
      row += cell.padStart(colWidth)
    }
    console.log(row)
  }

  // Direction-difference matrix: RMS angle between row's and col's
  // wind vectors, in degrees.
  console.log('\n   RMS angular disagreement (degrees):')
  console.log('   ' + ''.padEnd(11) +
              MODELS.map(m => shorten(m).padStart(colWidth)).join(''))
  for (const m1 of MODELS) {
    let row = '   ' + m1.padEnd(11)
    for (const m2 of MODELS) {
      const n = pairN[m1][m2]
      const radRms = n ? Math.sqrt(pairAngSqSum[m1][m2] / n) : null
      const deg = radRms != null ? radRms * 180 / Math.PI : null
      const cell = (m1 == m2) ? '   --' :
        (deg == null ? '   --' : deg.toFixed(0) + '°')
      row += cell.padStart(colWidth)
    }
    console.log(row)
  }

  // Per-model net bias vs the all-model meta-consensus (vector mean of
  // every available model at the same moment). Splits into magnitude
  // bias (signed) and angular bias (degrees).
  console.log('\n   Bias vs meta-consensus (vector mean of all models per moment):')
  const biasRows = []
  for (const m of MODELS) {
    let sumMag = 0, sumAngSq = 0, n = 0
    for (const sample of allConsensus) {
      const c = sample[m]
      if (!c) continue
      // Build meta from all OTHER models at this moment.
      let sx = 0, sy = 0, k = 0
      for (const m2 of MODELS) {
        if (m2 == m) continue
        const c2 = sample[m2]
        if (!c2) continue
        sx += c2.x; sy += c2.y; k++
      }
      if (k == 0) continue
      const mx = sx / k, my = sy / k
      const magM = Math.hypot(mx, my)
      const magC = Math.hypot(c.x, c.y)
      sumMag += magC - magM
      if (magM > 1e-3 && magC > 1e-3) {
        const cosA = Math.max(-1, Math.min(1,
          (c.x * mx + c.y * my) / (magC * magM)))
        const ang = Math.acos(cosA)
        sumAngSq += ang * ang
      }
      n++
    }
    biasRows.push({
      m, n,
      magBias: n ? sumMag / n : null,
      angRmsDeg: n ? Math.sqrt(sumAngSq / n) * 180 / Math.PI : null,
    })
  }
  console.log('   ' + 'model'.padEnd(14) + '       n'.padStart(11) +
              '   mag bias (m/s)'.padStart(18) +
              '   ang RMS (°)'.padStart(15))
  for (const r of biasRows) {
    const magStr = r.magBias == null ? '   --' :
      (r.magBias >= 0 ? '+' : '') + r.magBias.toFixed(3)
    console.log(`   ${r.m.padEnd(14)} ${r.n.toString().padStart(8)}` +
                `        ${magStr.padStart(8)}` +
                `       ${r.angRmsDeg == null ? '--' : r.angRmsDeg.toFixed(0).padStart(4)}`)
  }
}


if (isMainThread) main().catch(e => {console.error(e); process.exit(1)})
