// parcel — Lagrangian parcel-projection core estimator (ground-frame).
//
// Each in-thermal fix is treated as an air parcel released at its
// observed (lat, lon, alt, time) with vertical velocity W_i = netto
// climb rate. To estimate the core at output fix k at altitude z_k,
// every other in-thermal fix contributes its parcel's GROUND position
// at the moment that parcel crossed altitude z_k.
//
// For fix j:
//   Δt_cross = (z_k - z_j) / W_j
//   proj_lon = lon_j + windX_j · Δt_cross / (R_E · cosLat)
//   proj_lat = lat_j + windY_j · Δt_cross / R_E
//
// The predicted core is the equal-weighted mean of the top TOP_FRAC
// (default 5%, floor TOP_MIN samples) of these projected positions
// by lift. Top-fraction selection removes the count bias of a
// weighted centroid: with weighted-mean COM, well-sampled regions of
// moderate-but-not-peak lift can pull the answer simply because they
// have many samples; a hard cutoff to the strongest fraction drops
// those samples entirely.
//
// Crucially, the projection displaces each parcel by a wind drift
// proportional to its OWN Δt_cross, which depends on its OWN lift
// rate. So different fixes land at different projected ground
// positions even if they were originally at similar locations on
// the pilot's track. This is precisely what's drawn by the parcel-
// tracer visualization, and what lets the model produce a column-
// position estimate that's not constrained to lie on the pilot's
// track.
//
// Why ground-frame: air-frame factors out the wind drift uniformly
// across all fixes via the air-frame anchor, but here we need each
// parcel's per-fix wind to advect it for its own Δt_cross. That's a
// per-parcel, ground-frame operation.
//
// W extraction: same netto-median back-projection through the
// W·exp(-ρ²/R²) Gaussian lift profile as pkfit/agrad/atik. R fixed at 300m.

// Two distinct horizons (the previous W_HALF index window was a sloppy
// proxy for both):
//   T_MAX   — projection-reliability cap on |Δt_cross| = (z_k - z_j)/W_j.
//             Strong parcels can rise further than weak ones in the same
//             projection time, so this is naturally W-dependent.
//   T_FRESH — freshness cap on |t_arrival - t_k| where
//             t_arrival = t_j + Δt_cross. A parcel observed long ago
//             whose projection arrives at z_k *now* is fresh; a parcel
//             observed recently whose projection arrives at z_k far in
//             the future is stale.
const T_MAX        = +((typeof process != 'undefined' && process.env &&
                        process.env.PARCEL_T_MAX) || 120)
const T_FRESH      = +((typeof process != 'undefined' && process.env &&
                        process.env.PARCEL_T_FRESH) || 60)
const TOP_FRAC     = +((typeof process != 'undefined' && process.env &&
                        process.env.PARCEL_TOP_FRAC) || 0.05)
const TOP_MIN      = +((typeof process != 'undefined' && process.env &&
                        process.env.PARCEL_TOP_MIN)  || 5)
const R_FIXED      = 300
const W_MIN        = 0.3
const R_MIN_FIXES  = 3
const MIN_FIXES    = 4

const R_EARTH      = 6371000
const SINK_CONST   = 1.5


export const estimateCoreParcel = track => {
  const n = track.lat.length
  const coreX        = new Float32Array(n).fill(NaN)
  const coreY        = new Float32Array(n).fill(NaN)
  const coreStrength = new Float32Array(n).fill(NaN)
  const coreRadius   = new Float32Array(n).fill(NaN)
  const coreVar      = new Float32Array(n).fill(NaN)
  const coreResid    = new Float32Array(n).fill(NaN)

  if (!track.thermals || !track.windX) {
    track.coreX = coreX; track.coreY = coreY
    track.coreStrength = coreStrength; track.coreRadius = coreRadius
    track.coreVar = coreVar; track.coreResid = coreResid
    return
  }

  const lat0    = track.lat[n >> 1]
  const cosLat0 = Math.cos(lat0)

  for (const seg of track.thermals)
    runSegment(track, seg[0], seg[1], cosLat0,
               coreX, coreY, coreStrength, coreRadius, coreVar, coreResid)

  track.coreX = coreX; track.coreY = coreY
  track.coreStrength = coreStrength; track.coreRadius = coreRadius
  track.coreVar = coreVar; track.coreResid = coreResid
}


const runSegment = (track, a, b, cosLat0,
                    coreX, coreY, coreStrength, coreRadius, coreVar, coreResid) => {
  const [a2, b2] = trimToWind(track, a, b)
  if (a2 == null) return
  const m = b2 - a2 + 1
  if (m < MIN_FIXES) return

  const lat = track.lat, lon = track.lon, ele = track.ele
  const wx  = track.windX, wy = track.windY
  const climb = track.climb

  // Per-fix segment-relative ground-frame positions, in meters.
  // Anchor at first trimmed fix to keep numbers small.
  const px = new Float64Array(m)
  const py = new Float64Array(m)
  const lat_a = lat[a2], lon_a = lon[a2]
  for (let k = 0; k < m; k++) {
    px[k] = (lon[a2 + k] - lon_a) * cosLat0 * R_EARTH
    py[k] = (lat[a2 + k] - lat_a)             * R_EARTH
  }

  const netto = new Float64Array(m)
  for (let k = 0; k < m; k++) {
    const c = climb[a2 + k]
    netto[k] = Number.isFinite(c) ? c + SINK_CONST : 0
  }

  const r2 = R_FIXED * R_FIXED
  const ts = track.t
  for (let k = 0; k < m; k++) {
    const zk = ele[a2 + k]
    if (!Number.isFinite(zk)) continue
    const tk = ts[a2 + k]

    // Project EVERY in-segment fix's parcel to altitude z_k using its
    // own lift and wind. Keep only those whose projection is reliable
    // (|Δt_cross| ≤ T_MAX) and fresh — i.e. whose arrival time at z_k
    // is close to t_k (|t_arrival - t_k| ≤ T_FRESH). Freshness on the
    // arrival time is what we actually want; it lets old observations
    // contribute when their projection lands now, and rejects recent
    // observations whose projections land far in the past or future.
    const samplesW = [], samplesX = [], samplesY = []
    for (let j = 0; j < m; j++) {
      const Wj = netto[j]
      if (!(Wj > W_MIN)) continue
      const zj = ele[a2 + j]
      if (!Number.isFinite(zj)) continue
      const wxj = wx[a2 + j], wyj = wy[a2 + j]
      if (!Number.isFinite(wxj) || !Number.isFinite(wyj)) continue
      const dtCross = (zk - zj) / Wj
      if (Math.abs(dtCross) > T_MAX) continue
      const tArrival = ts[a2 + j] + dtCross
      if (Math.abs(tArrival - tk) > T_FRESH) continue
      samplesW.push(Wj)
      samplesX.push(px[j] + wxj * dtCross)
      samplesY.push(py[j] + wyj * dtCross)
    }
    if (samplesW.length < TOP_MIN) continue

    // Pick the top TOP_FRAC of samples by W (with a TOP_MIN floor) and
    // use the equal-weighted mean of their projected positions as the
    // predicted core. Hard top-fraction cutoff removes the count bias
    // of weighted-centroid (well-sampled regions of moderate-but-not-
    // peak lift dominating the mean).
    const sortIdx = samplesW.map((_, i) => i)
    sortIdx.sort((a, b) => samplesW[b] - samplesW[a])
    const targetCount = Math.max(TOP_MIN,
                                 Math.ceil(samplesW.length * TOP_FRAC))
    const take = Math.min(targetCount, sortIdx.length)
    let sumX = 0, sumY = 0
    for (let s = 0; s < take; s++) {
      const j = sortIdx[s]
      sumX += samplesX[j]
      sumY += samplesY[j]
    }
    const xc = sumX / take
    const yc = sumY / take

    // W via netto-median back-projection through the W·exp(ρ²/R²)
    // Gaussian lift profile, evaluated against the projected core position.
    // Iterates the SAME projected-sample set we used for position, so
    // freshness/T_MAX filters apply here too.
    const wEstimates = []
    for (let s = 0; s < samplesW.length; s++) {
      const w = samplesW[s]
      const dxw = samplesX[s] - xc
      const dyw = samplesY[s] - yc
      const d2  = dxw * dxw + dyw * dyw
      if (r2 < d2) continue
      const wEst = w * Math.exp(Math.sqrt(d2) / R_FIXED)
      if (Number.isFinite(wEst) && 0 < wEst) wEstimates.push(wEst)
    }
    let W = 0
    if (R_MIN_FIXES <= wEstimates.length) {
      wEstimates.sort((a, b) => a - b)
      W = wEstimates[wEstimates.length >> 1]
    } else {
      let mx = 0
      for (const w of samplesW) if (mx < w) mx = w
      W = mx > 0 ? mx : 0.5
    }

    const i = a2 + k
    const dx = xc - px[k]
    const dy = yc - py[k]
    const e  = Math.exp(-Math.sqrt(dx * dx + dy * dy) / R_FIXED)
    coreStrength[i] = W
    coreRadius[i]   = R_FIXED
    coreX[i]        = dx
    coreY[i]        = dy
    coreVar[i]      = 1               // unit weight; renderer requires > 0
    coreResid[i]    = W * e - netto[k]
  }
}


const trimToWind = (track, a, b) => {
  const wx = track.windX
  let i = a
  while (i <= b && !Number.isFinite(wx[i])) i++
  if (b < i) return [null, null]
  let j = b
  while (a <= j && !Number.isFinite(wx[j])) j--
  return [i, j]
}
