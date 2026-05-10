// Joint nonlinear LSQ thermal fit ("whar") per thermal segment.
//
// Despite the historical "Wharington" name we apply to the algorithm,
// the actual lift profile used here is the simple radial Gaussian
// W·exp(-ρ²/R²) — no sink-ring term, no second lobe. The full
// Allerton-Wharington model has a Mexican-hat shape with a negative
// sink ring around the column; we drop that because we have very
// little pilot data in the sink-ring region to constrain it.
//
// Models the thermal as four smooth altitude profiles:
//   x(h) = ax + bx·δ                   linear column path, x axis
//   y(h) = ay + by·δ                   linear column path, y axis
//   W(h) = W0 + W1·δ + W2·δ²           quadratic strength profile
//                                       (captures the weak-strong-weak life cycle)
//   R   = R0                            constant radius
//   δ   = h - h_mid                     altitude relative to thermal midpoint
//
// 8 parameters total: c = [ax, bx, ay, by, W0, W1, W2, R].
//
// For each fix i with pilot air-frame position p_i, observed lift w_i,
// observed gradient (gx_i, gy_i), and altitude h_i:
//
//   1. Lift residual:        r_lift = W(h_i)·exp(-ρ²/R²) - w_i
//                            ρ = |p_i - core(h_i)|
//   2. Direction residual:   r_dir  = nx·(yc - py) - ny·(xc - px)
//                            (gradient line through pilot must pass through core;
//                             linear form, weighted by lift² to down-weight
//                             weak-lift gradient noise)
//
// Plus weak Tikhonov priors on W0 (~3 m/s), W1, W2, R (~80m), and on the
// column slopes (linear column, no super-steep tilts unless data demands).
//
// Fit by Gauss-Newton + Levenberg-Marquardt damping, ~10-20 iterations.
// Initialized from a lift-weighted-band linear regression so the
// linearization starts in the right neighborhood.
//
// Why this is different from the other models:
//   - Uses lift VALUES as distance information (via the Gaussian lift
//     profile), not just as weights for position averaging. A fix in
//     low lift is interpreted
//     as "pilot far from core" — the model can keep the column where the
//     strong-lift evidence is, and explain the weak fix by distance.
//   - Smoothness in W(h) means weak-lift episodes can't be misread as
//     "thermal weakened here"; the only consistent explanation is pilot
//     drift. This is exactly what we want for the "plausible thermal
//     track" goal.

const WINDOW_HALF      = 10                // 2*N+1 fixes for per-fix gradient plane fit
const MIN_WINDOW_FIXES = 5
const MIN_GRAD_MAG     = 0.005             // m/s per m
const MIN_FIXES        = 8                 // need this many fixes to attempt fit
const MIN_FIXES_BAND_INIT = 3

const SIGMA_W          = 0.5               // m/s, lift residual scale
const SIGMA_DIR        = 10                // m, perpendicular-distance residual scale

const W0_PRIOR         = 3.0
const W0_PRIOR_SIGMA   = 3.0
const W1_PRIOR_SIGMA   = 0.05              // strength change per meter (tight: <5 m/s per 100m)
const W2_PRIOR_SIGMA   = 1e-3
const R_PRIOR          = 80
const R_PRIOR_SIGMA    = 60
const SLOPE_PRIOR_SIGMA = 1.0              // tilt rate (m/m) tight prior — column ~vertical

const R_MIN            = 20
const R_MAX            = 500
const W0_MIN           = 0.3
const W0_MAX           = 8.0

const ITER_MAX         = 25
const LM_INIT          = 1e-3
const LM_UP            = 10
const LM_DOWN          = 0.1
const LM_MAX           = 1e10
const TOL_REL          = 1e-5

const BAND_HEIGHT_M    = 25                // for initial estimate

const R_EARTH          = 6371000
const SINK_CONST       = 1.5


export const estimateCoreWhar = track => {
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

  // 1. Build air-frame pilot positions and netto-rate observations.
  const stepX = new Float64Array(m - 1)
  const stepY = new Float64Array(m - 1)
  computeAirSteps(track, a2, b2, cosLat0, stepX, stepY)
  const netto = computeNettoRate(track, a2, b2, stepX, stepY)
  const px = new Float64Array(m)
  const py = new Float64Array(m)
  for (let k = 0; k < m - 1; k++) {
    px[k + 1] = px[k] + stepX[k]
    py[k + 1] = py[k] + stepY[k]
  }
  const ele = track.ele

  // Build the per-fix arrays the optimizer reads. Only fixes with
  // finite altitude are used.
  const idx = []
  let altMin = +Infinity, altMax = -Infinity
  for (let k = 0; k < m; k++) {
    const e = ele[a2 + k]
    if (!Number.isFinite(e)) continue
    idx.push(k)
    if (e < altMin) altMin = e
    if (altMax < e) altMax = e
  }
  if (idx.length < MIN_FIXES) return
  if (altMax - altMin < BAND_HEIGHT_M) return

  // 2. Per-fix gradient via local plane fit (used for direction and
  // magnitude observations).
  const gx = new Float64Array(m)
  const gy = new Float64Array(m)
  const ok = new Uint8Array(m)
  for (let k = 0; k < m; k++) {
    const w = WINDOW_HALF
    const lo = k - w < 0  ? 0     : k - w
    const hi = m <= k + w ? m - 1 : k + w
    if (hi - lo + 1 < MIN_WINDOW_FIXES) continue
    const g = fitLocalGradient(px, py, netto, lo, hi, px[k], py[k])
    if (!g) continue
    if (Math.hypot(g[0], g[1]) < MIN_GRAD_MAG) continue
    gx[k] = g[0]; gy[k] = g[1]; ok[k] = 1
  }

  // 3. Initialize parameter vector. Linear column from per-band lift-COM
  // regression. W0 from top-quartile lift. W1, W2 = 0. R = R_PRIOR.
  const h0 = (altMin + altMax) / 2
  const c = initializeParameters(idx, px, py, ele, a2, netto, altMin, altMax, h0)
  if (!c) return

  // 4. Gauss-Newton + LM iterations.
  const fit = gaussNewton(c, idx, px, py, ele, a2, netto, gx, gy, ok, h0)
  if (!fit) return

  const [ax, bx, ay, by, W0, W1, W2, R] = fit

  // 5. Per-fix output.
  for (const k of idx) {
    const e = ele[a2 + k]
    const δ = e - h0
    const xc = ax + bx * δ
    const yc = ay + by * δ
    const W  = Math.max(W0_MIN, W0 + W1 * δ + W2 * δ * δ)
    const i  = a2 + k

    coreX[i] = xc - px[k]
    coreY[i] = yc - py[k]
    coreStrength[i] = W
    coreRadius[i]   = R
    coreVar[i]      = 1
    const dx = xc - px[k], dy = yc - py[k]
    const ρ2 = dx * dx + dy * dy
    coreResid[i]    = W * Math.exp(-ρ2 / (R * R)) - netto[k]
  }
}


// Initial parameter vector. Builds altitude-banded lift-weighted COMs,
// fits a weighted linear regression in altitude per axis to get the
// initial column path. W0 from the top-quartile of lift values.
const initializeParameters = (idx, px, py, ele, a2, netto, altMin, altMax, h0) => {
  const nBands = Math.max(1, Math.floor((altMax - altMin) / BAND_HEIGHT_M))
  const bandSums = new Array(nBands)
  for (let bi = 0; bi < nBands; bi++)
    bandSums[bi] = {h: altMin + (bi + 0.5) * BAND_HEIGHT_M, W: 0, X: 0, Y: 0}
  for (const k of idx) {
    const e = ele[a2 + k]
    const w = netto[k]
    if (!(w > 0)) continue
    const wt = w * w
    let bi = Math.floor((e - altMin) / BAND_HEIGHT_M)
    if (bi < 0) bi = 0
    if (nBands <= bi) bi = nBands - 1
    const b = bandSums[bi]
    b.W += wt
    b.X += wt * px[k]
    b.Y += wt * py[k]
  }
  // Weighted linear regression of band-COMs vs altitude per axis.
  let sW = 0, sH = 0, sX = 0, sY = 0
  let sHH = 0, sHX = 0, sHY = 0
  let nValid = 0
  for (const b of bandSums) {
    if (b.W <= 0) continue
    if (++nValid && nValid >= 0) {
      const wt = b.W
      const δ  = b.h - h0
      const cx = b.X / b.W
      const cy = b.Y / b.W
      sW  += wt
      sH  += wt * δ
      sX  += wt * cx
      sY  += wt * cy
      sHH += wt * δ * δ
      sHX += wt * δ * cx
      sHY += wt * δ * cy
    }
  }
  if (nValid < MIN_FIXES_BAND_INIT) return null
  const det = sW * sHH - sH * sH
  if (Math.abs(det) < 1e-9) return null
  const ax = (sHH * sX - sH * sHX) / det
  const bx = (sW  * sHX - sH * sX)  / det
  const ay = (sHH * sY - sH * sHY) / det
  const by = (sW  * sHY - sH * sY)  / det

  // W0 from top-quartile lift.
  const lifts = []
  for (const k of idx) if (Number.isFinite(netto[k])) lifts.push(netto[k])
  lifts.sort((a, b) => a - b)
  const qIdx = Math.max(0, Math.floor(lifts.length * 0.75))
  const W0 = clamp(lifts[qIdx] || W0_PRIOR, W0_MIN, W0_MAX)

  return new Float64Array([ax, bx, ay, by, W0, 0, 0, R_PRIOR])
}


const clamp = (x, lo, hi) => x < lo ? lo : hi < x ? hi : x


// Gauss-Newton with Levenberg-Marquardt damping.
const gaussNewton = (c, idx, px, py, ele, a2, netto, gx, gy, ok, h0) => {
  let cur = c.slice()
  let lambda = LM_INIT
  let prev = computeCost(cur, idx, px, py, ele, a2, netto, gx, gy, ok, h0)
  if (!Number.isFinite(prev)) return null

  for (let iter = 0; iter < ITER_MAX; iter++) {
    const {JtJ, Jtr} = buildNormalEquations(cur, idx, px, py, ele, a2, netto, gx, gy, ok, h0)
    // LM damping: scale diagonal of JtJ.
    for (let i = 0; i < 8; i++) JtJ[i * 8 + i] *= (1 + lambda)
    const delta = solve8x8(JtJ, Jtr)
    if (!delta) return null

    // Trial step (Gauss-Newton update is c = c - JtJ⁻¹·Jtr).
    const trial = new Float64Array(8)
    for (let i = 0; i < 8; i++) trial[i] = cur[i] - delta[i]
    trial[7] = clamp(trial[7], R_MIN, R_MAX)
    trial[4] = clamp(trial[4], W0_MIN, W0_MAX)

    const newCost = computeCost(trial, idx, px, py, ele, a2, netto, gx, gy, ok, h0)
    if (Number.isFinite(newCost) && newCost < prev) {
      cur = trial
      lambda *= LM_DOWN
      const rel = Math.abs(prev - newCost) / Math.max(1, prev)
      prev = newCost
      if (rel < TOL_REL) break
    } else {
      lambda *= LM_UP
      if (LM_MAX < lambda) break
    }
  }
  return cur
}


// Compute residuals for a parameter vector and return the total cost
// (sum of weighted squared residuals + priors).
const computeCost = (c, idx, px, py, ele, a2, netto, gx, gy, ok, h0) => {
  const ax = c[0], bx = c[1], ay = c[2], by = c[3]
  const W0 = c[4], W1 = c[5], W2 = c[6], R = c[7]
  const Rsq = R * R
  let cost = 0
  for (const k of idx) {
    const e = ele[a2 + k]
    const δ = e - h0
    const xc = ax + bx * δ, yc = ay + by * δ
    const W  = W0 + W1 * δ + W2 * δ * δ
    if (W <= 0) {cost += 1e6; continue}    // unphysical; penalize hard
    const dx = xc - px[k], dy = yc - py[k]
    const ρ2 = dx * dx + dy * dy
    const E  = Math.exp(-ρ2 / Rsq)
    const w  = netto[k]
    if (Number.isFinite(w)) {
      const r = W * E - w
      cost += (r / SIGMA_W) ** 2
    }
    if (ok[k]) {
      const wt   = (w > 0 ? w : 0) ** 2
      const mag  = Math.hypot(gx[k], gy[k])
      const nx   = gx[k] / mag
      const ny   = gy[k] / mag
      const r_d  = nx * dy - ny * dx
      cost += wt * (r_d / SIGMA_DIR) ** 2
    }
  }
  // Priors.
  cost += ((W0 - W0_PRIOR) / W0_PRIOR_SIGMA) ** 2
  cost += (W1 / W1_PRIOR_SIGMA) ** 2
  cost += (W2 / W2_PRIOR_SIGMA) ** 2
  cost += ((R  - R_PRIOR)  / R_PRIOR_SIGMA) ** 2
  cost += (bx / SLOPE_PRIOR_SIGMA) ** 2
  cost += (by / SLOPE_PRIOR_SIGMA) ** 2
  return cost
}


// Build JᵀJ (8×8) and Jᵀr (8) from all per-fix and prior residuals.
const buildNormalEquations = (c, idx, px, py, ele, a2, netto, gx, gy, ok, h0) => {
  const ax = c[0], bx = c[1], ay = c[2], by = c[3]
  const W0 = c[4], W1 = c[5], W2 = c[6], R = c[7]
  const Rsq = R * R, Rcb = R * Rsq

  const JtJ = new Float64Array(64)
  const Jtr = new Float64Array(8)
  const J   = new Float64Array(8)

  const accum = (J, r, w) => {
    for (let i = 0; i < 8; i++) {
      Jtr[i] += w * J[i] * r
      const wJi = w * J[i]
      for (let j = 0; j < 8; j++) JtJ[i * 8 + j] += wJi * J[j]
    }
  }

  for (const k of idx) {
    const e = ele[a2 + k]
    const δ = e - h0
    const xc = ax + bx * δ, yc = ay + by * δ
    const W  = W0 + W1 * δ + W2 * δ * δ
    const dx = xc - px[k], dy = yc - py[k]
    const ρ2 = dx * dx + dy * dy
    const E  = Math.exp(-ρ2 / Rsq)
    const pred = W * E
    const w  = netto[k]

    // Lift residual: r = W·E - w
    if (Number.isFinite(w) && W > 0) {
      const r = pred - w
      // Partials of r:
      //   ∂/∂xc = pred · (-2 dx/Rsq)   etc.
      //   ∂/∂W0 = E,  ∂/∂W1 = E·δ,  ∂/∂W2 = E·δ²
      //   ∂/∂R  = pred · (2 ρ²/R³)
      const fx = pred * (-2 * dx / Rsq)
      const fy = pred * (-2 * dy / Rsq)
      J[0] = fx
      J[1] = fx * δ
      J[2] = fy
      J[3] = fy * δ
      J[4] = E
      J[5] = E * δ
      J[6] = E * δ * δ
      J[7] = pred * 2 * ρ2 / Rcb
      accum(J, r, 1 / (SIGMA_W * SIGMA_W))
    }

    if (ok[k] && Number.isFinite(w) && w > 0) {
      const mag = Math.hypot(gx[k], gy[k])
      const nx  = gx[k] / mag
      const ny  = gy[k] / mag
      const wtL = w * w

      // Direction residual: r = nx·dy - ny·dx (linear in xc, yc).
      // ∂r/∂xc = -ny,  ∂r/∂yc = nx
      const r_d = nx * dy - ny * dx
      J[0] = -ny
      J[1] = -ny * δ
      J[2] = nx
      J[3] = nx * δ
      J[4] = 0; J[5] = 0; J[6] = 0; J[7] = 0
      accum(J, r_d, wtL / (SIGMA_DIR * SIGMA_DIR))
    }
  }

  // Priors.
  for (let i = 0; i < 8; i++) J[i] = 0
  J[4] = 1; accum(J, W0 - W0_PRIOR, 1 / (W0_PRIOR_SIGMA * W0_PRIOR_SIGMA)); J[4] = 0
  J[5] = 1; accum(J, W1,             1 / (W1_PRIOR_SIGMA * W1_PRIOR_SIGMA)); J[5] = 0
  J[6] = 1; accum(J, W2,             1 / (W2_PRIOR_SIGMA * W2_PRIOR_SIGMA)); J[6] = 0
  J[7] = 1; accum(J, R - R_PRIOR,    1 / (R_PRIOR_SIGMA  * R_PRIOR_SIGMA));  J[7] = 0
  J[1] = 1; accum(J, bx,             1 / (SLOPE_PRIOR_SIGMA * SLOPE_PRIOR_SIGMA)); J[1] = 0
  J[3] = 1; accum(J, by,             1 / (SLOPE_PRIOR_SIGMA * SLOPE_PRIOR_SIGMA)); J[3] = 0

  return {JtJ, Jtr}
}


// 8×8 Gaussian elimination with partial pivoting. Mutates A and r;
// returns r as solution or null on singular.
const solve8x8 = (A, r) => {
  for (let p = 0; p < 8; p++) {
    let pi = p, pv = Math.abs(A[p * 8 + p])
    for (let k = p + 1; k < 8; k++) {
      const v = Math.abs(A[k * 8 + p])
      if (pv < v) {pv = v; pi = k}
    }
    if (pv < 1e-12) return null
    if (pi != p) {
      for (let cc = 0; cc < 8; cc++) {
        const tmp = A[p * 8 + cc]
        A[p * 8 + cc] = A[pi * 8 + cc]
        A[pi * 8 + cc] = tmp
      }
      const tmp = r[p]; r[p] = r[pi]; r[pi] = tmp
    }
    const inv = 1 / A[p * 8 + p]
    for (let cc = 0; cc < 8; cc++) A[p * 8 + cc] *= inv
    r[p] *= inv
    for (let k = 0; k < 8; k++) {
      if (k == p) continue
      const f = A[k * 8 + p]
      if (f == 0) continue
      for (let cc = 0; cc < 8; cc++) A[k * 8 + cc] -= f * A[p * 8 + cc]
      r[k] -= f * r[p]
    }
  }
  return r
}


// Local plane fit. Same as gradCore.
const fitLocalGradient = (px, py, netto, lo, hi, cx, cy) => {
  let n = 0
  let sX = 0, sY = 0
  let sXX = 0, sXY = 0, sYY = 0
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


const trimToWind = (track, a, b) => {
  const wx = track.windX
  let i = a
  while (i <= b && !Number.isFinite(wx[i])) i++
  if (b < i) return [null, null]
  let j = b
  while (a <= j && !Number.isFinite(wx[j])) j--
  return [i, j]
}


const computeAirSteps = (track, a, b, cosLat0, stepX, stepY) => {
  const lat = track.lat, lon = track.lon, t = track.t
  const wx  = track.windX, wy = track.windY
  const m   = b - a + 1
  const wxi = new Float64Array(m)
  const wyi = new Float64Array(m)
  let prev = a
  for (let k = 0; k < m; k++) {
    const i = a + k
    if (Number.isFinite(wx[i])) {
      wxi[k] = wx[i]; wyi[k] = wy[i]; prev = i
      continue
    }
    let nxt = i + 1
    while (nxt <= b && !Number.isFinite(wx[nxt])) nxt++
    if (b < nxt) {wxi[k] = wx[prev]; wyi[k] = wy[prev]; continue}
    const f = (i - prev) / (nxt - prev)
    wxi[k] = wx[prev] * (1 - f) + wx[nxt] * f
    wyi[k] = wy[prev] * (1 - f) + wy[nxt] * f
  }
  for (let k = 0; k < m - 1; k++) {
    const i  = a + k
    const dt = t[i + 1] - t[i]
    const gx = (lon[i + 1] - lon[i]) * cosLat0 * R_EARTH
    const gy = (lat[i + 1] - lat[i])           * R_EARTH
    const wxMid = 0.5 * (wxi[k] + wxi[k + 1])
    const wyMid = 0.5 * (wyi[k] + wyi[k + 1])
    stepX[k] = gx - wxMid * dt
    stepY[k] = gy - wyMid * dt
  }
}


// Constant-sink netto: see gradCore.js. stepX/stepY unused.
const computeNettoRate = (track, a, b, stepX, stepY) => {
  const climb = track.climb
  const m = b - a + 1
  const out = new Float64Array(m)
  for (let k = 0; k < m; k++) {
    const c = climb[a + k]
    out[k] = Number.isFinite(c) ? c + SINK_CONST : 0
  }
  return out
}
