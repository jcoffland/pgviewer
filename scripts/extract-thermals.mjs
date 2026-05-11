// Extract a diverse, parallel-detected set of shared-thermal events
// from competition IGC archives, write per-pilot IGC snippets.
//
// Pipeline:
//   1. Walk task directories under given roots (default igc/pwca, igc/civl).
//   2. For each task, in parallel (worker pool), parse each pilot's IGC,
//      run Track's existing _analyse to detect thermal segments.
//      Output per pilot: list of {pilot, tStart, tEnd, centroid, alt}.
//   3. Within each task, cluster pilot thermals: connected components
//      where centroids ≤ CLUSTER_RADIUS_M apart AND time windows overlap.
//      Each component = a "shared thermal".
//   4. Filter to ≥MIN_PILOTS members and ≥MIN_DURATION total span.
//   5. Build a normalized feature vector per shared thermal:
//        [time_in_task, log(n_pilots), log(duration),
//         lat_in_task, lon_in_task, alt_in_task]
//      where each "_in_task" is min-max normalized over the task.
//   6. Farthest-point sample N thermals from the candidate pool.
//   7. For each picked thermal, write per-pilot IGC snippets containing
//      that pilot's B records inside [tStart-buffer, tEnd+buffer], with
//      the original IGC headers preserved.
//   8. Emit igc/thermals/manifest.json with full candidate list and
//      picked subset.
//
// Usage:
//   node scripts/extract-thermals.mjs [--out PATH] [--count N] [--seed N]
//                                     [--roots PATH ...]

import {Worker, isMainThread, parentPort, workerData} from 'worker_threads'
import {readFileSync, writeFileSync, mkdirSync, readdirSync,
        statSync, existsSync, rmSync} from 'fs'
import {join, basename, dirname, relative} from 'path'
import os from 'os'
import {fileURLToPath} from 'url'


// ─── Tunables ─────────────────────────────────────────────────────────────
const CLUSTER_RADIUS_M = 500
const MIDPOINT_TOL_S   = 120        // |midpoint_A - midpoint_B| ≤ this
                                    // is what links two pilot thermals.
                                    // Prevents transitive chains across
                                    // a hotspot used repeatedly across
                                    // the day (each cycle is its own event).
const MIN_PILOTS       = 3
const MIN_DURATION_S   = 180        // shared-thermal total span
const SNIPPET_BUFFER_S = 30
const ROLL_S           = 15         // sub-thermal climb-rate window
const SUB_MIN_DUR_S    = 60         // sub-thermal minimum duration
const SUB_MIN_GAIN_M   = 50         // sub-thermal minimum altitude gain
const SUB_MIN_ROT_RAD  = 2 * Math.PI // sub-thermal needs ≥ one full turn
                                     // of *signed* (monotone-direction)
                                     // heading rotation. Filters out
                                     // landings, retrieves on roads,
                                     // walking, and ridge soaring —
                                     // none of which complete a full
                                     // single-direction circle while
                                     // also climbing 50m in 60s.
const PROX_RADIUS_M    = 500        // include any pilot whose track passes
                                    // within this many meters of the cluster
                                    // centroid during the cluster window
const PROX_MIN_DUR_S   = 30         // minimum in-proximity duration to keep
                                    // a pilot's snippet
const N_WORKERS        = Math.min(32, os.cpus().length)
const DEFAULT_COUNT    = 80
const DEFAULT_ROOTS    = ['igc/pwca', 'igc/civl']
const DEFAULT_OUT      = 'igc/thermals'
const R_EARTH          = 6371000


// ─── Worker code path ────────────────────────────────────────────────────
if (!isMainThread) {
  const {paths} = workerData
  const {Track}    = await import('../src/analysis/track.js')
  const {Coord}    = await import('../src/analysis/coord.js')
  const IGCParser  = (await import('igc-parser')).default

  // Split a Track._analyse-detected thermal segment [a, b] into one or
  // more sub-thermals. Track._analyse uses condense(60) which fuses any
  // two thermal runs separated by ≤ 60s, so a pilot doing two distinct
  // climbs with a brief glide between gets one merged segment. We split
  // on sustained sink: a fix counts as "actively climbing" iff its
  // ROLL_S-second rolling-mean climb rate is positive. Each contiguous
  // run of actively-climbing fixes (with duration ≥ SUB_MIN_DUR_S and
  // gain ≥ SUB_MIN_GAIN_M) is a sub-thermal.
  const subdivideThermal = (track, a, b) => {
    const n = b - a + 1
    if (n < 3) return []
    const climbR = new Float32Array(n)
    for (let k = 0; k < n; k++) {
      const i = a + k
      const t = track.t[i]
      let lo = i
      while (lo > a && t - track.t[lo - 1] <= ROLL_S / 2) lo--
      let hi = i
      while (hi < b && track.t[hi + 1] - t <= ROLL_S / 2) hi++
      const dt = track.t[hi] - track.t[lo]
      climbR[k] = dt > 0 ? (track.ele[hi] - track.ele[lo]) / dt : 0
    }
    const subs = []
    let s = -1
    for (let k = 0; k < n; k++) {
      if (climbR[k] > 0) {
        if (s == -1) s = k
      } else if (s != -1) {
        subs.push([a + s, a + k - 1])
        s = -1
      }
    }
    if (s != -1) subs.push([a + s, b])
    return subs.filter(([rs, re]) => {
      if (track.t[re] - track.t[rs] < SUB_MIN_DUR_S) return false
      if (track.ele[re] - track.ele[rs] < SUB_MIN_GAIN_M) return false
      // Signed heading-rotation accumulator. Real circling thermals
      // produce monotone (CW or CCW) accumulated rotation ≥ 2π. Ridge
      // back-and-forth, retrieves, and landings do not.
      const lat0 = track.lat[rs]
      const cosLat0 = Math.cos(lat0)
      let prevH = null
      let total = 0
      for (let i = rs; i < re; i++) {
        const dx = (track.lon[i + 1] - track.lon[i]) * cosLat0
        const dy = (track.lat[i + 1] - track.lat[i])
        if (dx == 0 && dy == 0) continue
        const h = Math.atan2(dy, dx)
        if (prevH != null) {
          let dh = h - prevH
          if (dh >  Math.PI) dh -= 2 * Math.PI
          if (dh < -Math.PI) dh += 2 * Math.PI
          total += dh
        }
        prevH = h
      }
      return Math.abs(total) >= SUB_MIN_ROT_RAD
    })
  }

  // Per [a, b] index range, compute centroid + altitude stats for one
  // sub-thermal record.
  const summarize = (track, a, b) => {
    let sLat = 0, sLon = 0, sAlt = 0, lo = +Infinity, hi = -Infinity
    const n = b - a + 1
    for (let i = a; i <= b; i++) {
      sLat += track.lat[i]
      sLon += track.lon[i]
      sAlt += track.ele[i]
      if (track.ele[i] < lo) lo = track.ele[i]
      if (track.ele[i] > hi) hi = track.ele[i]
    }
    return {
      tStart: track.t[a],
      tEnd:   track.t[b],
      duration: track.t[b] - track.t[a],
      latRad: sLat / n,
      lonRad: sLon / n,
      altMean: sAlt / n,
      altLo: lo, altHi: hi,
    }
  }

  const out = []
  const transferList = []
  for (const path of paths) {
    try {
      const text = readFileSync(path, 'utf8')
      const parsed = IGCParser.parse(text, {lenient: true})
      const fixes = parsed.fixes || []
      if (fixes.length < 60) {
        out.push({path, thermals: [], lat: null, lon: null, t: null})
        continue
      }

      // Lightweight altitude fusion: prefer GPS, fall back to pressure.
      const elev = fixes.map(f =>
        (f.gpsAltitude && f.gpsAltitude != 0) ? f.gpsAltitude :
        (f.pressureAltitude || 0))
      const coords = fixes.map((f, i) =>
        Coord.deg(f.latitude, f.longitude, elev[i], new Date(f.timestamp)))

      const track = new Track(coords)   // _analyse runs in constructor
      const thermals = []
      for (const [a, b] of track.thermals)
        for (const [s, e] of subdivideThermal(track, a, b))
          thermals.push(summarize(track, s, e))

      // Per-fix position lookup for proximity-based snippet extraction.
      // Float32 radians give ~0.4m precision at Earth-scale, ample for
      // our 500m proximity test.
      const np = track.lat.length
      const lat = new Float32Array(np)
      const lon = new Float32Array(np)
      const t   = new Float64Array(np)
      for (let i = 0; i < np; i++) {
        lat[i] = track.lat[i]
        lon[i] = track.lon[i]
        t  [i] = track.t  [i]
      }
      out.push({path, thermals, lat, lon, t})
      transferList.push(lat.buffer, lon.buffer, t.buffer)
    } catch (e) {
      out.push({path, thermals: [], lat: null, lon: null, t: null,
                error: String(e.message || e)})
    }
  }
  parentPort.postMessage(out, transferList)
}
// ─── End worker code path ────────────────────────────────────────────────


// ─── Main thread ─────────────────────────────────────────────────────────
const parseArgs = () => {
  const out = {count: DEFAULT_COUNT, seed: 1, out: DEFAULT_OUT, roots: []}
  const argv = process.argv.slice(2)
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a == '--count') out.count = parseInt(argv[++i])
    else if (a == '--seed') out.seed = parseInt(argv[++i])
    else if (a == '--out')  out.out = argv[++i]
    else if (a == '--roots') {
      while (i + 1 < argv.length && !argv[i + 1].startsWith('--'))
        out.roots.push(argv[++i])
    }
    else throw new Error(`unknown flag: ${a}`)
  }
  if (!out.roots.length) out.roots = DEFAULT_ROOTS
  return out
}


// Linear congruential PRNG so seed is reproducible.
const makeRng = seed => {
  let s = seed >>> 0
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 0x100000000
  }
}


// Find every (compName, taskName, [igcPaths]) under each root.
// Layout assumed: <root>/<comp>/<task>/<pilot>.igc
const findTasks = roots => {
  const tasks = []
  for (const root of roots) {
    if (!existsSync(root)) continue
    for (const comp of readdirSync(root)) {
      const compDir = join(root, comp)
      if (!statSync(compDir).isDirectory()) continue
      for (const task of readdirSync(compDir)) {
        const taskDir = join(compDir, task)
        if (!statSync(taskDir).isDirectory()) continue
        const igcs = readdirSync(taskDir)
          .filter(f => f.toLowerCase().endsWith('.igc'))
          .map(f => join(taskDir, f))
        if (igcs.length >= MIN_PILOTS) tasks.push({root, comp, task, igcs})
      }
    }
  }
  return tasks
}


// Run a worker pool over a list of paths, return aggregated results.
const runWorkerPool = async paths => {
  const chunks = []
  const chunkSize = Math.ceil(paths.length / N_WORKERS)
  for (let i = 0; i < paths.length; i += chunkSize)
    chunks.push(paths.slice(i, i + chunkSize))
  const here = fileURLToPath(import.meta.url)
  const results = await Promise.all(chunks.map(chunk =>
    new Promise((resolve, reject) => {
      const w = new Worker(here, {workerData: {paths: chunk}})
      w.once('message', resolve)
      w.once('error',   reject)
      w.once('exit', code => {
        if (code != 0) reject(new Error(`worker exit ${code}`))
      })
    })
  ))
  return results.flat()
}


// Cluster pilot thermals within a task by spatial-temporal overlap.
// Returns shared thermals: {pilots:[{path, thermal}], tStart, tEnd, ...}
const clusterThermals = pilotResults => {
  // Flatten to a single list of (pilotIdx, thermal) pairs.
  const items = []
  for (let pi = 0; pi < pilotResults.length; pi++)
    for (const t of pilotResults[pi].thermals)
      items.push({pi, t})
  if (!items.length) return []

  // Union-find over items.
  const par = new Int32Array(items.length)
  for (let i = 0; i < items.length; i++) par[i] = i
  const find = i => {let r = i; while (par[r] != r) r = par[r]
                     while (par[i] != r) {const n = par[i]; par[i] = r; i = n}
                     return r}
  const unite = (a, b) => {const ra = find(a), rb = find(b)
                           if (ra != rb) par[ra] = rb}

  // Sort by midpoint for efficient pair scan.
  const mid = t => (t.tStart + t.tEnd) * 0.5
  const order = [...items.keys()].sort((x, y) => mid(items[x].t) - mid(items[y].t))
  for (let i = 0; i < order.length; i++) {
    const A = items[order[i]]
    const mA = mid(A.t)
    for (let j = i + 1; j < order.length; j++) {
      const B = items[order[j]]
      const mB = mid(B.t)
      if (mB - mA > MIDPOINT_TOL_S) break   // sorted; nothing closer past here
      if (A.pi == B.pi) continue            // same pilot, ignore
      const dLat = A.t.latRad - B.t.latRad
      const dLon = A.t.lonRad - B.t.lonRad
      const meanLat = (A.t.latRad + B.t.latRad) * 0.5
      const dx = dLon * Math.cos(meanLat) * R_EARTH
      const dy = dLat * R_EARTH
      if (dx * dx + dy * dy > CLUSTER_RADIUS_M * CLUSTER_RADIUS_M) continue
      unite(order[i], order[j])
    }
  }

  // Gather components.
  const buckets = new Map()
  for (let i = 0; i < items.length; i++) {
    const r = find(i)
    if (!buckets.has(r)) buckets.set(r, [])
    buckets.get(r).push(items[i])
  }

  const shared = []
  for (const list of buckets.values()) {
    // Distinct pilots
    const pilotSet = new Set(list.map(x => x.pi))
    if (pilotSet.size < MIN_PILOTS) continue
    let tMin = +Infinity, tMax = -Infinity
    let sLat = 0, sLon = 0, sAlt = 0
    let altLo = +Infinity, altHi = -Infinity
    let n = 0
    for (const x of list) {
      if (x.t.tStart < tMin) tMin = x.t.tStart
      if (x.t.tEnd   > tMax) tMax = x.t.tEnd
      sLat += x.t.latRad; sLon += x.t.lonRad
      sAlt += x.t.altMean
      if (x.t.altLo < altLo) altLo = x.t.altLo
      if (x.t.altHi > altHi) altHi = x.t.altHi
      n++
    }
    if (tMax - tMin < MIN_DURATION_S) continue
    shared.push({
      pilots: list,                          // [{pi, t}]
      pilotSet,                              // Set<pilotIdx>
      tStart: tMin, tEnd: tMax,
      duration: tMax - tMin,
      latRad: sLat / n, lonRad: sLon / n,
      altMean: sAlt / n, altLo, altHi,
      nPilots: pilotSet.size,
    })
  }
  return shared
}


// Min-max normalize x within [lo, hi]. If hi==lo, return 0.5.
const norm = (x, lo, hi) => hi == lo ? 0.5 : (x - lo) / (hi - lo)


// Build feature vectors. Per-task min/max for time/lat/lon/alt.
const buildFeatures = candidates => {
  // Group by (root,comp,task) for per-task normalization.
  const byTask = new Map()
  for (const c of candidates) {
    const k = `${c.root}|${c.comp}|${c.task}`
    if (!byTask.has(k)) byTask.set(k, [])
    byTask.get(k).push(c)
  }
  for (const list of byTask.values()) {
    let tLo = +Infinity, tHi = -Infinity
    let laLo = +Infinity, laHi = -Infinity
    let loLo = +Infinity, loHi = -Infinity
    let alLo = +Infinity, alHi = -Infinity
    for (const c of list) {
      if (c.tStart < tLo) tLo = c.tStart
      if (c.tEnd   > tHi) tHi = c.tEnd
      if (c.latRad < laLo) laLo = c.latRad
      if (c.latRad > laHi) laHi = c.latRad
      if (c.lonRad < loLo) loLo = c.lonRad
      if (c.lonRad > loHi) loHi = c.lonRad
      if (c.altMean < alLo) alLo = c.altMean
      if (c.altMean > alHi) alHi = c.altMean
    }
    for (const c of list) {
      const tMid = (c.tStart + c.tEnd) * 0.5
      c.feat = [
        norm(tMid, tLo, tHi),
        Math.log(c.nPilots),
        Math.log(c.duration),
        norm(c.latRad, laLo, laHi),
        norm(c.lonRad, loLo, loHi),
        norm(c.altMean, alLo, alHi),
      ]
    }
  }
  // Normalize log dims globally so they sit in same scale as [0,1] dims.
  const dims = candidates[0].feat.length
  const lo = new Array(dims).fill(+Infinity)
  const hi = new Array(dims).fill(-Infinity)
  for (const c of candidates)
    for (let d = 0; d < dims; d++) {
      if (c.feat[d] < lo[d]) lo[d] = c.feat[d]
      if (c.feat[d] > hi[d]) hi[d] = c.feat[d]
    }
  for (const c of candidates)
    for (let d = 0; d < dims; d++)
      c.feat[d] = norm(c.feat[d], lo[d], hi[d])
}


// Farthest-point sampling. Returns array of indices into candidates.
const samplePicks = (candidates, count, rng) => {
  const N = candidates.length
  if (N <= count) return [...Array(N).keys()]
  const picked = [Math.floor(rng() * N)]
  const dist = new Float64Array(N).fill(+Infinity)
  const updateDist = idx => {
    const f = candidates[idx].feat
    for (let i = 0; i < N; i++) {
      let s = 0
      const fi = candidates[i].feat
      for (let d = 0; d < f.length; d++) {const v = fi[d] - f[d]; s += v * v}
      if (s < dist[i]) dist[i] = s
    }
  }
  updateDist(picked[0])
  while (picked.length < count) {
    let best = -1, bestD = -1
    for (let i = 0; i < N; i++)
      if (bestD < dist[i]) {bestD = dist[i]; best = i}
    picked.push(best)
    updateDist(best)
  }
  return picked
}


// Reconstruct the IGC date in UTC ms from an HFDTE record.
const parseHFDTE = line => {
  const m = /HFDTE(?:DATE:)?(\d{2})(\d{2})(\d{2})/.exec(line)
  if (!m) return null
  const dd = +m[1], mm = +m[2], yy = +m[3]
  return Date.UTC(2000 + yy, mm - 1, dd)
}


// Write per-pilot IGC snippets for one shared thermal.
const writeSnippet = (origPath, tStartMs, tEndMs, outPath) => {
  const text = readFileSync(origPath, 'utf8')
  const lines = text.split(/\r?\n/)
  let igcDate = null
  const out = []
  let nB = 0
  for (const line of lines) {
    if (line.startsWith('HFDTE')) {
      igcDate = parseHFDTE(line)
      out.push(line); continue
    }
    if (line.startsWith('B') && line.length >= 7) {
      if (igcDate == null) continue
      const hh = +line.slice(1, 3)
      const mi = +line.slice(3, 5)
      const ss = +line.slice(5, 7)
      const ts = igcDate + (hh * 3600 + mi * 60 + ss) * 1000
      if (ts >= tStartMs && ts <= tEndMs) {out.push(line); nB++}
      continue
    }
    out.push(line)
  }
  if (nB == 0) return 0
  mkdirSync(dirname(outPath), {recursive: true})
  writeFileSync(outPath, out.join('\n'))
  return nB
}


const main = async () => {
  const args = parseArgs()
  const t0 = Date.now()
  const tasks = findTasks(args.roots)
  console.log(`Found ${tasks.length} tasks across ${args.roots.length} roots`)

  // Process all tasks; build candidate shared thermals. Each task's
  // worker results carry per-flight position arrays we'll later use to
  // do proximity-based snippet extraction (so the snippet population
  // includes pilots transiting near the thermal, not just the ones who
  // were classified as in-thermal at this moment — otherwise the model
  // is graded only on "we know lift was here" data and a constant-up
  // predictor scores well).
  const candidates = []
  let nIgc = 0, nDetected = 0
  for (const task of tasks) {
    nIgc += task.igcs.length
    const results = await runWorkerPool(task.igcs)
    nDetected += results.reduce((s, r) => s + r.thermals.length, 0)
    const shared = clusterThermals(results)
    for (const sh of shared) {
      const pilotPaths = []
      for (const x of sh.pilots) pilotPaths.push({
        path: results[x.pi].path, thermal: x.t})
      candidates.push({
        root: task.root, comp: task.comp, task: task.task,
        tStart: sh.tStart, tEnd: sh.tEnd, duration: sh.duration,
        latRad: sh.latRad, lonRad: sh.lonRad,
        altMean: sh.altMean, altLo: sh.altLo, altHi: sh.altHi,
        nPilots: sh.nPilots,                 // pilots actively climbing
        pilots:  pilotPaths,                 // [{path, thermal}]
        // Per-task flight positions for the proximity pass below.
        _flights: results.filter(r => r.lat),  // skip parse-failed
      })
    }
    process.stdout.write(`  ${task.comp}/${task.task}: ${task.igcs.length} igc → ${shared.length} shared thermals\n`)
  }
  console.log(`Parsed ${nIgc} IGCs, detected ${nDetected} per-pilot ` +
              `sub-thermals, ${candidates.length} qualifying shared ` +
              `thermals (≥${MIN_PILOTS} pilots, ≥${MIN_DURATION_S}s).`)
  if (!candidates.length) {console.error('no candidates'); process.exit(1)}

  buildFeatures(candidates)
  const rng = makeRng(args.seed)
  const picks = samplePicks(candidates, args.count, rng)
  const pickedSet = new Set(picks)
  console.log(`Sampled ${picks.length} thermals (seed=${args.seed}).`)

  // Clean output dir for picked thermals (idempotent).
  if (existsSync(args.out))
    rmSync(args.out, {recursive: true, force: true})

  // For each picked shared thermal, find every pilot whose snippet
  // should be emitted. The included time range per pilot is the union
  // of:
  //   1. their cluster-member sub-thermal (if any) — always included
  //      so a cluster member's full circling track is preserved even
  //      when their orbit takes them outside PROX_RADIUS_M of the
  //      *cluster* centroid (which can land 500m+ from individual
  //      member sub-thermal centroids in transitive-chain clusters)
  //   2. any in-proximity range within [tMin, tMax] — captures
  //      transit pilots who passed near the thermal without circling
  // Returns null if neither yields any covered fixes.
  const findIncludedRange = (flight, lat0, lon0, tMin, tMax, memberThermal) => {
    const lat = flight.lat, lon = flight.lon, ts = flight.t
    const np  = ts.length
    let tEnter = +Infinity, tExit = -Infinity

    // (1) cluster member: always include their sub-thermal time range.
    if (memberThermal) {
      tEnter = Math.min(tEnter, memberThermal.tStart)
      tExit  = Math.max(tExit,  memberThermal.tEnd)
    }

    // (2) any in-proximity fix within the cluster's time window.
    let lo = 0, hi = np
    while (lo < hi) {const m = (lo + hi) >>> 1
                    if (ts[m] < tMin) lo = m + 1; else hi = m}
    const start = lo
    lo = start; hi = np
    while (lo < hi) {const m = (lo + hi) >>> 1
                    if (ts[m] <= tMax) lo = m + 1; else hi = m}
    const end = lo
    if (end > start) {
      const cosLat = Math.cos(lat0)
      const r2 = PROX_RADIUS_M * PROX_RADIUS_M
      let firstIn = -1, lastIn = -1
      for (let i = start; i < end; i++) {
        const dLat = lat[i] - lat0
        const dLon = (lon[i] - lon0) * cosLat
        const dxm = dLon * R_EARTH
        const dym = dLat * R_EARTH
        if (dxm * dxm + dym * dym <= r2) {
          if (firstIn < 0) firstIn = i
          lastIn = i
        }
      }
      if (firstIn >= 0) {
        tEnter = Math.min(tEnter, ts[firstIn])
        tExit  = Math.max(tExit,  ts[lastIn])
      }
    }

    if (tEnter > tExit) return null
    return [tEnter, tExit]
  }

  const manifest = {generatedAt: new Date().toISOString(),
                    seed: args.seed, count: args.count,
                    proximityRadiusM: PROX_RADIUS_M,
                    candidates: [], picked: []}
  let snippetCount = 0
  for (let ci = 0; ci < candidates.length; ci++) {
    const c = candidates[ci]
    const isPicked = pickedSet.has(ci)
    const baseEntry = {
      root: c.root, comp: c.comp, task: c.task,
      tStart: c.tStart, tEnd: c.tEnd, duration: c.duration,
      lat: c.latRad * 180 / Math.PI,
      lon: c.lonRad * 180 / Math.PI,
      altMean: c.altMean, altLo: c.altLo, altHi: c.altHi,
      nPilotsClimbing: c.nPilots,             // identified by clustering
      feat: c.feat,
    }
    manifest.candidates.push(baseEntry)
    if (!isPicked) continue

    // Stable thermal id: HHMMSS within the day plus pilot count.
    const ms = c.tStart * 1000
    const d  = new Date(ms)
    const pad = n => String(n).padStart(2, '0')
    const stamp = `${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}`
    // Map source-IGC path → that pilot's cluster-member sub-thermal,
    // for the inclusion union below.
    const memberByPath = new Map(c.pilots.map(p => [p.path, p.thermal]))
    const pilotEntries = []
    for (const flight of c._flights) {
      const memberThermal = memberByPath.get(flight.path) || null
      const range = findIncludedRange(flight, c.latRad, c.lonRad,
                                      c.tStart, c.tEnd, memberThermal)
      if (!range) continue
      const [tEnter, tExit] = range
      // Cluster members always pass the duration filter (their sub-
      // thermal was ≥ SUB_MIN_DUR_S by construction). The filter only
      // gates transit pilots whose proximity passage was very brief.
      if (!memberThermal && tExit - tEnter < PROX_MIN_DUR_S) continue
      const pilotId = basename(flight.path).replace(/\.igc$/i, '')
      const tStartMs = (tEnter - SNIPPET_BUFFER_S) * 1000
      const tEndMs   = (tExit  + SNIPPET_BUFFER_S) * 1000
      pilotEntries.push({
        pilotId, sourcePath: flight.path,
        tEnter, tExit, tStartMs, tEndMs,
        isMember: !!memberThermal,
      })
    }
    if (!pilotEntries.length) continue
    const thermalId = `${stamp}_n${pilotEntries.length}`
    const outDir = join(args.out, c.comp, c.task, thermalId)
    const writtenPilots = []
    for (const p of pilotEntries) {
      const outFile = join(outDir, `${p.pilotId}.igc`)
      const nB = writeSnippet(p.sourcePath, p.tStartMs, p.tEndMs, outFile)
      if (nB > 0) {
        snippetCount++
        writtenPilots.push({
          pilotId: p.pilotId, sourcePath: p.sourcePath,
          tEnter: p.tEnter, tExit: p.tExit,
          inProxDuration: p.tExit - p.tEnter,
          isClusterMember: p.isMember,
          snippetFixes: nB,
        })
      }
    }
    manifest.picked.push({
      ...baseEntry, thermalId,
      outDir: relative('.', outDir),
      nPilotsInProx: writtenPilots.length,
      pilots: writtenPilots,
    })
  }

  // Sort manifest.candidates by (comp, task, tStart) for human reading.
  manifest.candidates.sort((a, b) =>
    a.comp.localeCompare(b.comp) || a.task.localeCompare(b.task) ||
    a.tStart - b.tStart)
  manifest.picked.sort((a, b) =>
    a.comp.localeCompare(b.comp) || a.task.localeCompare(b.task) ||
    a.tStart - b.tStart)
  mkdirSync(args.out, {recursive: true})
  writeFileSync(join(args.out, 'manifest.json'),
                JSON.stringify(manifest, null, 2))
  const dt = ((Date.now() - t0) / 1000).toFixed(1)
  console.log(`Wrote ${snippetCount} pilot snippets across ${picks.length} thermals to ${args.out}/ (manifest.json + dirs) in ${dt}s.`)
}


if (isMainThread) main().catch(e => {console.error(e); process.exit(1)})
