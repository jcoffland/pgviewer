// ROI-based validation of thermal models.
//
// Usage: node scripts/roi-validate.mjs <igc1> <igc2> [<igc3> ...]
//
// Per source flight A, per detected thermal segment, build a region
// of interest (ROI):
//   - 2D center = COM (mean lat/lon) of A's CIRCLING fixes in segment
//   - vertical extent = [minAlt, maxAlt] of A's whole segment
//   - horizontal extent = ROI_RADIUS meter cylinder
//   - time extent = ±TEMPORAL_WINDOW seconds of A's segment span
//
// Eligible test fixes from ALL tracks:
//   - inside the cylinder (≤ ROI_RADIUS from COM)
//   - inside [minAlt - ALT_PAD, maxAlt + ALT_PAD]
//   - within the time window
//   - NOT a circling fix that defined this ROI (i.e. exclude A's
//     own circling fixes within this segment from being scored
//     against this ROI; B's circling fixes elsewhere are included)
//
// Per fix: rising = (climb > RISING_THRESH). Inside model = (fix is
// within the model's predicted volume per the existing per-fix R/W
// machinery in collectVolumeMembership).
//
// Confusion matrix per model:
//   TP rising AND inside model
//   FP not rising AND inside model
//   FN rising AND outside model
//   TN not rising AND outside model
// Aggregate across all ROIs from all source flights.

import {readFileSync}     from 'fs'
import IGCParser          from 'igc-parser'
import {analyzeTrack}  from '../src/analysis/pipeline.js'

const ROI_RADIUS      = 500
const ALT_PAD         = 25         // m; soft padding on alt extent
const TEMPORAL_WINDOW = 180        // s
const RISING_THRESH   = 0.25       // m/s
const R_EARTH         = 6371000


const parseFile = path => {
  const text   = readFileSync(path, 'utf8')
  const parsed = IGCParser.parse(text, {lenient: true})
  const name   = path.split('/').pop().replace(/\.igc$/i, '')
  return analyzeTrack(parsed, name)
}


// Compute ROIs for one track. Returns array of {sourceIdx, segIdx,
// comLat, comLon, altLo, altHi, tLo, tHi, circlingMask}.
// circlingMask is a Set of fix indices in source track that defined
// this ROI (to exclude from scoring against it).
const buildROIs = (sourceIdx, track) => {
  const out = []
  if (!track.thermals?.length || !track.inCircle) return out
  for (let s = 0; s < track.thermals.length; s++) {
    const [a, b] = track.thermals[s]
    let sumLat = 0, sumLon = 0, n = 0
    let altLo = Infinity, altHi = -Infinity
    const circling = new Set()
    for (let i = a; i <= b; i++) {
      if (track.inCircle[i]) {
        sumLat += track.lat[i]
        sumLon += track.lon[i]
        n++
        circling.add(i)
      }
      const e = track.ele[i]
      if (Number.isFinite(e)) {
        if (e < altLo) altLo = e
        if (altHi < e) altHi = e
      }
    }
    if (n < 5) continue                          // not enough circling
    out.push({
      sourceIdx,
      segIdx: s,
      comLat: sumLat / n,
      comLon: sumLon / n,
      altLo, altHi,
      tLo: track.t[a], tHi: track.t[b],
      circlingMask: circling,
    })
  }
  return out
}


// Distance from (lat, lon) to (comLat, comLon) in meters using a flat
// approximation around comLat (good enough at sub-km scales).
const dist = (lat, lon, comLat, comLon) => {
  const cosLat = Math.cos(comLat)
  const dx = (lon - comLon) * cosLat * R_EARTH
  const dy = (lat - comLat)           * R_EARTH
  return Math.hypot(dx, dy)
}


// True if fix `i` of `track` is inside the model's predicted volume
// at this altitude/time. Mirrors collectPairs' inclusion test.
const insideModelVolume = (predSegs, track, i, cosLat0) => {
  const altB   = track.ele[i]
  const tB     = track.t[i]
  if (!Number.isFinite(altB)) return false

  for (const seg of predSegs) {
    if (altB < seg.altLo || altB > seg.altHi) continue
    const k = nearestByAlt(seg.fixes, altB)
    const r = seg.fixes[k]
    if (Math.abs(r.alt - altB) > 25) continue
    if (Math.abs(r.t   - tB)   > TEMPORAL_WINDOW) continue
    const dx = (track.lon[i] - r.coreLon) * cosLat0 * R_EARTH
    const dy = (track.lat[i] - r.coreLat)            * R_EARTH
    const d  = Math.hypot(dx, dy)
    if (d <= r.R) return true
  }
  return false
}


// Build per-segment prediction structures (same as the cross-validate
// script). Each entry sorts fixes by altitude for binary search.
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
      fixes.sort((p, q) => p.alt - q.alt)
      segs.push({altLo, altHi, fixes, segIdx: s})
    }
  }
  return segs
}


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


const main = () => {
  const paths = process.argv.slice(2)
  if (paths.length < 1) {
    console.error('usage: node scripts/roi-validate.mjs <igc1> [<igc2> ...]')
    process.exit(1)
  }
  const tracks = paths.map(parseFile)
  console.log(`Parsed ${tracks.length} tracks`)
  for (const t of tracks)
    console.log(`  ${t.filename}: ${t.lat.length} fixes, ${t.thermals.length} thermals`)

  console.log(`\nROI radius: ${ROI_RADIUS}m  alt pad: ${ALT_PAD}m  ` +
              `time window: ±${TEMPORAL_WINDOW}s  rising: > ${RISING_THRESH} m/s`)

  const modelNames = tracks[0].thermalModels.map(m => m.name)

  // Build all ROIs.
  const rois = []
  for (let s = 0; s < tracks.length; s++) {
    for (const r of buildROIs(s, tracks[s])) rois.push(r)
  }
  console.log(`\nTotal ROIs: ${rois.length}`)

  // For each model, accumulate confusion matrix across all ROIs.
  const confByModel = new Map()
  for (const m of modelNames) confByModel.set(m, {tp: 0, fp: 0, fn: 0, tn: 0})

  // Pre-compute per-track cosLat0 for fast distance.
  const cosLat0 = tracks.map(t => Math.cos(t.lat[t.lat.length >> 1]))

  // Pre-build prediction segments per (model, source).
  const predCache = new Map()
  for (const m of modelNames)
    for (let s = 0; s < tracks.length; s++)
      predCache.set(`${m}|${s}`, buildPredictionSegments(tracks[s], m))

  for (const roi of rois) {
    // Find every fix in every track that lies inside the ROI cylinder
    // and time/alt window. Skip A's circling fixes that defined it.
    const eligible = []  // {tIdx, fIdx, rising}
    for (let ti = 0; ti < tracks.length; ti++) {
      const t = tracks[ti]
      for (let i = 0; i < t.lat.length; i++) {
        const altI = t.ele[i]
        if (altI < roi.altLo - ALT_PAD || roi.altHi + ALT_PAD < altI) continue
        const tI = t.t[i]
        if (tI < roi.tLo - TEMPORAL_WINDOW || roi.tHi + TEMPORAL_WINDOW < tI) continue
        if (ti == roi.sourceIdx && roi.circlingMask.has(i)) continue
        const d = dist(t.lat[i], t.lon[i], roi.comLat, roi.comLon)
        if (d > ROI_RADIUS) continue
        const c = t.climb[i]
        if (!Number.isFinite(c)) continue
        eligible.push({tIdx: ti, fIdx: i, rising: c > RISING_THRESH})
      }
    }
    if (!eligible.length) continue

    // For each model, score the eligible fixes against the source's
    // model prediction for this thermal segment.
    for (const model of modelNames) {
      const segs = predCache.get(`${model}|${roi.sourceIdx}`)
      const conf = confByModel.get(model)
      for (const {tIdx, fIdx, rising} of eligible) {
        const inside = insideModelVolume(segs, tracks[tIdx], fIdx, cosLat0[tIdx])
        if (rising && inside)        conf.tp++
        else if (!rising && inside)  conf.fp++
        else if (rising && !inside)  conf.fn++
        else                         conf.tn++
      }
    }
  }

  // Report.
  console.log('\nROI confusion matrix per model:')
  console.log('  ' + 'model'.padEnd(18) +
              '       TP       FP       FN       TN' +
              '   precision  recall    F1')
  const rows = []
  for (const [m, c] of confByModel) {
    const prec   = c.tp + c.fp ? c.tp / (c.tp + c.fp) : null
    const recall = c.tp + c.fn ? c.tp / (c.tp + c.fn) : null
    const f1     = prec != null && recall != null && prec + recall > 0
                 ? 2 * prec * recall / (prec + recall) : null
    rows.push({m, c, prec, recall, f1})
  }
  rows.sort((a, b) => (b.f1 ?? -1) - (a.f1 ?? -1))
  for (const r of rows) {
    const fmt = (v, w) => v.toString().padStart(w)
    const pct = v => v == null ? '   --' : (v * 100).toFixed(1).padStart(6) + '%'
    console.log(`  ${r.m.padEnd(18)}  ${fmt(r.c.tp, 7)}  ${fmt(r.c.fp, 7)}  ${fmt(r.c.fn, 7)}  ${fmt(r.c.tn, 7)}` +
                `   ${pct(r.prec)}  ${pct(r.recall)}  ${pct(r.f1)}`)
  }
}


main()
