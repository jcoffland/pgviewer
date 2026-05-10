// Per-fix wind estimation. Three-stage pipeline (per algorithm):
//
//   1. For each detected thermal segment, run a per-circle wind
//      estimator. All seven estimators run at parse time; results
//      stash in track.windModels[]. The canonical (first) entry —
//      cosfit — also lives at track.windX/Y/airSpeed/windVar for
//      backward-compatible consumption by core-fit algorithms.
//        'cosfit'    — closed-form 3-param linear cosine fit, with
//                      Bayesian airspeed prior
//        'cosine'    — XCSoar's iterative cosine fit
//        'closure'   — geometric closure (start-to-end displacement)
//        'mean'      — fix-count mean of velocity vectors
//        'vfit'      — algebraic circle fit in velocity space
//        'binned'    — heading-binned velocity-circle fit
//        'resampled' — drop-reversals, resample, average
//   2. Hampel filter the time-ordered measurement list to drop
//      outliers — vector distance > k · MAD over local neighbors.
//   3. Feed surviving measurements into a WindStore which answers
//      (time, alt) queries with quality+time+altitude weighted avg.
//
// Per-fix wind = store's answer at (t[i], ele[i]). Fixes without any
// nearby measurement (>5 min, >1km altitude diff) get NaN.
// Per-fix airspeed = |ground_velocity - wind|.

import {fitCirclesInSegment}          from './circlingWind.js'
import {fitCirclesInSegmentClosure}   from './closureWind.js'
import {fitCirclesInSegmentMean}      from './meanWind.js'
import {fitCirclesInSegmentVfit}      from './vfitWind.js'
import {fitCirclesInSegmentBinned}    from './binnedWind.js'
import {fitCirclesInSegmentResampled} from './resampledWind.js'
import {fitCirclesInSegmentCosfit}    from './cosfitWind.js'
import {WindStore}                    from './windStore.js'

// Order matters: first entry is canonical (consumed by core fits).
const WIND_ALGOS_ALL = ['cosfit', 'cosine', 'closure', 'mean',
                        'vfit', 'binned', 'resampled']
// Primitive algos run their own circle-fit + Hampel + WindStore pipeline.
// Derived algos (like 'remean') are computed by combining the per-fix
// outputs of one or more primitives — they don't have a runEstimator.
const PRIMITIVE_ALGOS = new Set(WIND_ALGOS_ALL)
const R_EARTH        = 6371000
const HAMPEL_HALF    = 4
const HAMPEL_K       = 3
const HAMPEL_MIN     = 4
const HAMPEL_MAD_MIN = 0.1


// Build wind estimates for the named algorithms. Defaults to all
// primitive algos; pass a subset to skip work. The first entry of
// `algos` is canonical (aliased to track.windX/Y/...) and is what
// core fits consume.
//
// Derived algos like 'remean' combine the per-fix outputs of one or
// more primitives. We auto-include any required primitives during
// computation, then drop them from the final track.windModels if the
// caller didn't ask for them — track.windModels matches `algos` in
// both content and order.
export const estimateWind = (track, algos = WIND_ALGOS_ALL) => {
  const n = track.lat.length
  track.windModels = []

  if (n < 2 || !track.thermals?.length) {
    const z = new Float32Array(n).fill(NaN)
    track.windX = z; track.windY = z; track.windVar = z; track.airSpeed = z
    for (const name of algos)
      track.windModels.push({name, windX: z, windY: z, windVar: z, airSpeed: z})
    return
  }

  // Resolve which primitive algos we actually need to run.
  const needed = new Set()
  for (const a of algos) {
    if (PRIMITIVE_ALGOS.has(a)) {needed.add(a); continue}
    if (a == 'remean') {needed.add('resampled'); needed.add('mean'); continue}
    if (a == 'allavg') {for (const p of WIND_ALGOS_ALL) needed.add(p); continue}
    throw new Error(`unknown wind algo: ${a}`)
  }

  const lat0    = track.lat[n >> 1]
  const cosLat0 = Math.cos(lat0)

  const gx      = new Float64Array(n)
  const gy      = new Float64Array(n)
  const trackHd = new Float64Array(n)
  computeGroundVelocity(track, cosLat0, gx, gy, trackHd)

  for (const algo of needed) {
    const fits = []
    for (const [a, b] of track.thermals)
      for (const f of runEstimator(algo, a, b, track, cosLat0, gx, gy, trackHd))
        fits.push(f)

    const survivors = hampelFilter(fits)
    const store = new WindStore()
    for (const f of survivors) store.add(f.tCenter, f.alt, f.wx, f.wy, f.quality)

    const windX    = new Float32Array(n).fill(NaN)
    const windY    = new Float32Array(n).fill(NaN)
    const windVar  = new Float32Array(n).fill(NaN)
    const airSpeed = new Float32Array(n).fill(NaN)
    for (let i = 0; i < n; i++) {
      const r = store.getWind(track.t[i], track.ele[i])
      if (!r.found) continue
      windX[i]    = r.wx
      windY[i]    = r.wy
      windVar[i]  = 0
      airSpeed[i] = Math.hypot(gx[i] - r.wx, gy[i] - r.wy)
    }
    track.windModels.push({name: algo, windX, windY, windVar, airSpeed})
  }

  // Derived: remean = pointwise average of resampled and mean per-fix
  // wind vectors, falling back to whichever is finite when only one
  // has coverage at a given fix.
  if (algos.includes('remean')) {
    const r = track.windModels.find(w => w.name == 'resampled')
    const m = track.windModels.find(w => w.name == 'mean')
    const windX    = new Float32Array(n).fill(NaN)
    const windY    = new Float32Array(n).fill(NaN)
    const windVar  = new Float32Array(n).fill(NaN)
    const airSpeed = new Float32Array(n).fill(NaN)
    for (let i = 0; i < n; i++) {
      const rx = r.windX[i], ry = r.windY[i]
      const mx = m.windX[i], my = m.windY[i]
      const haveR = Number.isFinite(rx)
      const haveM = Number.isFinite(mx)
      let wx, wy
      if      (haveR && haveM) {wx = (rx + mx) * 0.5; wy = (ry + my) * 0.5}
      else if (haveR)          {wx = rx; wy = ry}
      else if (haveM)          {wx = mx; wy = my}
      else continue
      windX[i]    = wx
      windY[i]    = wy
      windVar[i]  = 0
      airSpeed[i] = Math.hypot(gx[i] - wx, gy[i] - wy)
    }
    track.windModels.push({name: 'remean', windX, windY, windVar, airSpeed})
  }

  // Derived: allavg = pointwise mean of every available primitive.
  // For each fix, average the finite wind vectors across all primitives;
  // a fix with zero finite primitives stays NaN (no coverage).
  if (algos.includes('allavg')) {
    const prims = WIND_ALGOS_ALL.map(name =>
      track.windModels.find(w => w.name == name)).filter(Boolean)
    const windX    = new Float32Array(n).fill(NaN)
    const windY    = new Float32Array(n).fill(NaN)
    const windVar  = new Float32Array(n).fill(NaN)
    const airSpeed = new Float32Array(n).fill(NaN)
    for (let i = 0; i < n; i++) {
      let sx = 0, sy = 0, k = 0
      for (const p of prims) {
        const px = p.windX[i]
        if (!Number.isFinite(px)) continue
        sx += px
        sy += p.windY[i]
        k++
      }
      if (!k) continue
      const wx = sx / k, wy = sy / k
      windX[i]    = wx
      windY[i]    = wy
      windVar[i]  = 0
      airSpeed[i] = Math.hypot(gx[i] - wx, gy[i] - wy)
    }
    track.windModels.push({name: 'allavg', windX, windY, windVar, airSpeed})
  }

  // Reorder to match `algos`, dropping any auto-included primitives
  // the caller didn't ask for.
  const ordered = []
  for (const name of algos) {
    const w = track.windModels.find(x => x.name == name)
    if (w) ordered.push(w)
  }
  track.windModels = ordered

  // Canonical: first entry of `algos`.
  const canon = track.windModels[0]
  track.windX    = canon.windX
  track.windY    = canon.windY
  track.windVar  = canon.windVar
  track.airSpeed = canon.airSpeed
}


const runEstimator = (algo, a, b, track, cosLat0, gx, gy, trackHd) => {
  const t = track.t, ele = track.ele
  switch (algo) {
    case 'cosfit':    return fitCirclesInSegmentCosfit(a, b, t, ele, gx, gy, trackHd)
    case 'cosine':    return fitCirclesInSegment(a, b, t, ele, gx, gy, trackHd)
    case 'closure':   return fitCirclesInSegmentClosure(a, b, t, ele,
                                                        track.lat, track.lon, cosLat0,
                                                        gx, gy, trackHd)
    case 'mean':      return fitCirclesInSegmentMean(a, b, t, ele, gx, gy, trackHd)
    case 'vfit':      return fitCirclesInSegmentVfit(a, b, t, ele, gx, gy, trackHd)
    case 'binned':    return fitCirclesInSegmentBinned(a, b, t, ele, gx, gy, trackHd)
    case 'resampled': return fitCirclesInSegmentResampled(a, b, t, ele, gx, gy, trackHd)
    default: throw new Error(`unknown wind algo: ${algo}`)
  }
}


// Drop measurements whose 2D distance from the local median exceeds
// HAMPEL_K · MAD. Window = HAMPEL_HALF neighbors each side, clipped
// at array boundaries. MAD is floored at HAMPEL_MAD_MIN to avoid
// rejecting legitimate small variations when neighbors happen to
// agree closely. Returns a new array of survivors.
const hampelFilter = fits => {
  const n = fits.length
  if (n < HAMPEL_MIN) return fits.slice()
  const out = []
  const dxBuf = new Float64Array(2 * HAMPEL_HALF)
  const dyBuf = new Float64Array(2 * HAMPEL_HALF)
  const distBuf = new Float64Array(2 * HAMPEL_HALF)
  for (let i = 0; i < n; i++) {
    const lo = Math.max(0, i - HAMPEL_HALF)
    const hi = Math.min(n - 1, i + HAMPEL_HALF)
    let m = 0
    for (let j = lo; j <= hi; j++) {
      if (j == i) continue
      dxBuf[m] = fits[j].wx
      dyBuf[m] = fits[j].wy
      m++
    }
    if (m < HAMPEL_MIN) {out.push(fits[i]); continue}
    const medX = median(dxBuf, m)
    const medY = median(dyBuf, m)
    for (let k = 0; k < m; k++)
      distBuf[k] = Math.hypot(dxBuf[k] - medX, dyBuf[k] - medY)
    const mad = Math.max(HAMPEL_MAD_MIN, median(distBuf, m))
    const dev = Math.hypot(fits[i].wx - medX, fits[i].wy - medY)
    if (dev <= HAMPEL_K * mad) out.push(fits[i])
  }
  return out
}


// Median of the first `len` values of a (the buffer may have stale
// values past len). Sorts in place. Linear-time selection would be
// faster but len is small (≤8).
const median = (a, len) => {
  const copy = a.slice(0, len)
  copy.sort((p, q) => p - q)
  const mid = len >> 1
  return len % 2 ? copy[mid] : 0.5 * (copy[mid - 1] + copy[mid])
}


const computeGroundVelocity = (track, cosLat0, gx, gy, trackHd) => {
  const lat = track.lat, lon = track.lon, t = track.t
  const n = lat.length
  for (let i = 0; i < n; i++) {
    const iPrev = 0 < i     ? i - 1 : i
    const iNext = i < n - 1 ? i + 1 : i
    const dt = t[iNext] - t[iPrev]
    if (dt <= 0) {gx[i] = 0; gy[i] = 0; trackHd[i] = 0; continue}
    const dx = (lon[iNext] - lon[iPrev]) * cosLat0 * R_EARTH / dt
    const dy = (lat[iNext] - lat[iPrev]) * R_EARTH / dt
    gx[i] = dx
    gy[i] = dy
    trackHd[i] = Math.atan2(dx, dy)            // 0 = north, π/2 = east
  }
}
