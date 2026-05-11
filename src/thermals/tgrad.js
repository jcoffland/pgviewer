// tgrad — Tikhonov-regularized gradient triangulation. Folds together
// what used to live in grad / agrad / tik / atik:
//
// Algorithm (from grad):
//   At each fix we fit a local plane to (px, py, netto) over a small
//   window, giving a 2D gradient g = (∂w/∂x, ∂w/∂y) that points uphill
//   — toward the core for any unimodal lift distribution. Each fix's
//   gradient defines a ray from p_i in direction g_i / |g_i|. The
//   thermal core is the point that minimises the sum of squared
//   perpendicular distances to all rays — a standard 2×2 LSQ.
//
//   Key property vs the EKF/LSQ joint fits: position drops out of the
//   joint W/R fit, so the W↔R degeneracy (paper §V.C, Tabor diydrones
//   post) doesn't bite the position estimate; (xc, yc) comes from
//   triangulation alone.
//
//   W and R are then *extracted* from gradient magnitudes, not refit.
//   For the Gaussian lift profile W·exp(-ρ²/R²), |∇w| = (2ρ/R²)·w, so
//   each fix with a usable gradient + netto contributes an R² estimate
//   via   R² = 2·w·ρ/|∇w|.   Median across the segment for robustness.
//   W follows: W_i = w_i · exp(ρ_i²/R²), median across fixes. Both fall
//   back to defaults when too few usable estimates exist.
//
//   Pilot positions are in the air-mass frame (cumulative wind-corrected
//   steps from the segment's first fix). Same frame the EKF/LSQ use,
//   same netto observations.
//
// Per-fix weighting (from agrad):
//   - No lift floor: every positive-netto fix contributes weighted only
//     by its lift². Density correction handles the weak-lift-density
//     bias that the floor was previously suppressing.
//   - Altitude-density correction in fitWindow with power 0.5 (mild
//     1/√count weighting). Each fix's triangulation contribution gets
//     divided by √(count of fixes in same altitude bin), so a band the
//     pilot lingered in for 60 s contributes less than its fix count
//     would otherwise dictate.
//   - WINDOW_HALF=10 and ALT_DENS_POWER=0.5 are empirical optima from a
//     parameter sweep on the snippet validation set.
//
// Regularization (from atik):
//   Solves (A + λI) c = b + λ · COM with λ = sumW · ANCHOR_ALPHA. The
//   COM anchor and the gradient triangulation share the same per-fix
//   weights, so density correction and lift² apply to both. This makes
//   the position estimate robust to segments where the gradient
//   triangulation alone is poorly conditioned (e.g. concentric circling
//   with low gradient signal).

import {ThermalModel} from './thermalModel.js'


const WINDOW_HALF      = 10        // 2*N+1 fixes for per-fix gradient plane fit (~21s @ 1Hz)
const SLIDE_HALF       = 180       // ±fixes for position triangulation window
const W_HALF           = 45        // ±fixes for strength (W) estimation — narrow so W can vary along the climb
const TUKEY_ALPHA      = 0.5       // outer 25% of window tapers; inner 50% flat
const ANCHOR_ALPHA     = 0.5       // Tikhonov weight: λ = sumW · ANCHOR_ALPHA
const MIN_WINDOW_FIXES = 5         // need this many to fit a plane
const MIN_GRAD_MAG     = 0.005     // m/s per m; below = noise, drop ray
const MIN_RAYS         = 4         // triangulation needs this many
const R_RHO_MIN        = 15        // skip near-core fixes (R formula degenerate)
const W_MIN            = 0.3       // skip negative/weak netto in R/W extraction
const R_FALLBACK       = 80        // when extraction fails
const R_MIN_OUT        = 20
const R_MAX_OUT        = 500
const R_SCALE          = 1.0       // post-hoc scaling on stored coreRadius
const R_MIN_FIXES      = 3         // need this many estimates to take median
const ALT_BIN_M        = 10        // altitude-density bin width
const ALT_DENS_POWER   = 0.5       // mild 1/√count weighting

const R_EARTH          = 6371000
const MIN_FIXES        = 4
const R_VARIO          = 0.7
const SINK_CONST       = 1.5


export class TgradModel extends ThermalModel {
  static modelName = 'tgrad'

  estimate(track) {
    const n      = track.lat.length
    const fields = ThermalModel.emptyFields(n)
    if (!track.thermals || !track.windX) {
      ThermalModel.writeFields(track, fields)
      return
    }
    const lat0    = track.lat[n >> 1]
    const cosLat0 = Math.cos(lat0)
    const {coreX, coreY, coreStrength, coreRadius, coreVar, coreResid} = fields
    for (const seg of track.thermals)
      runSegment(track, seg[0], seg[1], cosLat0,
                 coreX, coreY, coreStrength, coreRadius, coreVar, coreResid)
    ThermalModel.writeFields(track, fields)
  }
}


const runSegment = (track, a, b, cosLat0,
                    coreX, coreY, coreStrength, coreRadius, coreVar, coreResid) => {
  const [a2, b2] = trimToWind(track, a, b)
  if (a2 == null) return
  const m = b2 - a2 + 1
  if (m < MIN_FIXES) return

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

  // Altitude-density weights: per-fix weight = 1 / count^ALT_DENS_POWER
  // where count is fixes-in-same-altitude-bin.
  const ele = track.ele
  let altMin = +Infinity, altMax = -Infinity
  for (let k = 0; k < m; k++) {
    const e = ele[a2 + k]
    if (!Number.isFinite(e)) continue
    if (e < altMin) altMin = e
    if (altMax < e) altMax = e
  }
  let densW
  if (Number.isFinite(altMin)) {
    const nBins = Math.max(1, Math.ceil((altMax - altMin) / ALT_BIN_M) + 1)
    const counts = new Int32Array(nBins)
    const binOf  = new Int32Array(m)
    for (let k = 0; k < m; k++) {
      const e = ele[a2 + k]
      if (!Number.isFinite(e)) {binOf[k] = -1; continue}
      const bi = Math.min(nBins - 1, Math.floor((e - altMin) / ALT_BIN_M))
      binOf[k] = bi
      counts[bi]++
    }
    densW = new Float64Array(m)
    for (let k = 0; k < m; k++) {
      const bi = binOf[k]
      densW[k] = (bi >= 0 && counts[bi] > 0)
        ? Math.pow(counts[bi], -ALT_DENS_POWER) : 0
    }
  } else {
    densW = new Float64Array(m).fill(1)
  }

  const gx = new Float64Array(m)
  const gy = new Float64Array(m)
  const ok = new Uint8Array(m)
  for (let k = 0; k < m; k++) {
    const w = WINDOW_HALF
    const lo = k - w < 0     ? 0     : k - w
    const hi = m <= k + w    ? m - 1 : k + w
    if (hi - lo + 1 < MIN_WINDOW_FIXES) continue
    const g = fitLocalGradient(px, py, netto, lo, hi, px[k], py[k])
    if (!g) continue
    if (Math.hypot(g[0], g[1]) < MIN_GRAD_MAG) continue
    gx[k] = g[0]; gy[k] = g[1]; ok[k] = 1
  }

  for (let k = 0; k < m; k++) {
    const lo = Math.max(0,     k - SLIDE_HALF)
    const hi = Math.min(m - 1, k + SLIDE_HALF)
    fitWindow(a2, k, lo, hi, px, py, netto, gx, gy, ok, densW,
              coreX, coreY, coreStrength, coreRadius, coreVar, coreResid)
  }
}


const fitWindow = (a2, k, lo, hi, px, py, netto, gx, gy, ok, densW,
                   coreX, coreY, coreStrength, coreRadius, coreVar, coreResid) => {
  const i = a2 + k

  const flatThr   = 1 - TUKEY_ALPHA
  const taperRate = Math.PI / TUKEY_ALPHA
  let A00 = 0, A01 = 0, A11 = 0
  let b0  = 0, b1  = 0
  let comX = 0, comY = 0, sumW = 0
  let nRays = 0
  for (let j = lo; j <= hi; j++) {
    if (!ok[j]) continue
    const lj = netto[j]
    if (!(lj > 0)) continue
    const x = Math.abs(j - k) / SLIDE_HALF
    const taper = x <= flatThr ? 1
                : 0.5 * (1 + Math.cos((x - flatThr) * taperRate))
    // lift² · Tukey taper · density (1/count^ALT_DENS_POWER).
    const wt = lj * lj * taper * densW[j]
    const mag = Math.hypot(gx[j], gy[j])
    const dx  = gx[j] / mag
    const dy  = gy[j] / mag
    const a00 = wt * (1 - dx * dx)
    const a01 = wt *    -dx * dy
    const a11 = wt * (1 - dy * dy)
    A00 += a00; A01 += a01; A11 += a11
    b0  += a00 * px[j] + a01 * py[j]
    b1  += a01 * px[j] + a11 * py[j]
    comX += wt * px[j]
    comY += wt * py[j]
    sumW += wt
    nRays++
  }
  if (nRays < MIN_RAYS) return
  if (sumW <= 0) return

  const cmX = comX / sumW
  const cmY = comY / sumW
  const lambda = sumW * ANCHOR_ALPHA
  A00 += lambda
  A11 += lambda
  b0  += lambda * cmX
  b1  += lambda * cmY

  const det = A00 * A11 - A01 * A01
  if (det < 1e-3) return
  const xc = ( A11 * b0 - A01 * b1) / det
  const yc = (-A01 * b0 + A00 * b1) / det

  const r2Estimates = []
  for (let j = lo; j <= hi; j++) {
    if (!ok[j]) continue
    const dx = px[j] - xc
    const dy = py[j] - yc
    const rho = Math.hypot(dx, dy)
    if (rho < R_RHO_MIN) continue
    const w = netto[j]
    if (w < W_MIN) continue
    const mag = Math.hypot(gx[j], gy[j])
    const r2est = 2 * w * rho / mag
    if (Number.isFinite(r2est) && 0 < r2est) r2Estimates.push(r2est)
  }
  let R = R_FALLBACK
  if (R_MIN_FIXES <= r2Estimates.length) {
    r2Estimates.sort((a, b) => a - b)
    const r2med = r2Estimates[r2Estimates.length >> 1]
    R = Math.sqrt(r2med)
    if (R < R_MIN_OUT) R = R_MIN_OUT
    if (R_MAX_OUT < R) R = R_MAX_OUT
  }

  const wLo = Math.max(lo, k - W_HALF)
  const wHi = Math.min(hi, k + W_HALF)
  const wEstimates = []
  const r2 = R * R
  for (let j = wLo; j <= wHi; j++) {
    const w = netto[j]
    if (w < W_MIN) continue
    const dx = px[j] - xc
    const dy = py[j] - yc
    const d2 = dx * dx + dy * dy
    if (r2 < d2) continue
    const wEst = w * Math.exp(d2 / r2)
    if (Number.isFinite(wEst) && 0 < wEst) wEstimates.push(wEst)
  }
  let W = 0
  if (R_MIN_FIXES <= wEstimates.length) {
    wEstimates.sort((a, b) => a - b)
    W = wEstimates[wEstimates.length >> 1]
  } else {
    for (let j = wLo; j <= wHi; j++)
      if (Number.isFinite(netto[j]) && W < netto[j]) W = netto[j]
    if (W <= 0) W = 0.5
  }

  let rss = 0
  for (let j = lo; j <= hi; j++) {
    if (!ok[j]) continue
    const mag = Math.hypot(gx[j], gy[j])
    const dx  = gx[j] / mag
    const dy  = gy[j] / mag
    const rx  = xc - px[j]
    const ry  = yc - py[j]
    const proj = rx * dx + ry * dy
    const perp2 = rx * rx + ry * ry - proj * proj
    if (0 < perp2) rss += perp2
  }
  const sigma2 = nRays <= 2 ? R_VARIO * R_VARIO : rss / (nRays - 2)
  const invDet = 1 / det
  let xyVar  = sigma2 * (A11 + A00) * invDet
  if (!Number.isFinite(xyVar) || xyVar <= 0) xyVar = R_VARIO * R_VARIO

  const dx = xc - px[k]
  const dy = yc - py[k]
  const e  = Math.exp(-(dx * dx + dy * dy) / r2)
  coreStrength[i] = W
  coreRadius[i]   = Math.min(R * R_SCALE, R_MAX_OUT)
  coreX[i]        = dx
  coreY[i]        = dy
  coreVar[i]      = xyVar
  coreResid[i]    = W * e - netto[k]
}


const fitLocalGradient = (px, py, netto, lo, hi, cx, cy) => {
  let n00 = 0, n01 = 0, n02 = 0
  let           n11 = 0, n12 = 0
  let                    n22 = 0
  let r0 = 0, r1 = 0, r2 = 0
  let cnt = 0
  for (let k = lo; k <= hi; k++) {
    const w = netto[k]
    if (!Number.isFinite(w)) continue
    const x = px[k] - cx
    const y = py[k] - cy
    n00 += 1
    n01 += x;       n02 += y
    n11 += x * x;   n12 += x * y
    n22 += y * y
    r0  += w
    r1  += w * x
    r2  += w * y
    cnt++
  }
  if (cnt < MIN_WINDOW_FIXES) return null

  const M = [
    n00, n01, n02, r0,
    n01, n11, n12, r1,
    n02, n12, n22, r2
  ]
  for (let r = 0; r < 3; r++) {
    let pr = r, pv = Math.abs(M[r * 4 + r])
    for (let k = r + 1; k < 3; k++) {
      const v = Math.abs(M[k * 4 + r])
      if (pv < v) {pv = v; pr = k}
    }
    if (pv < 1e-9) return null
    if (pr != r)
      for (let c = 0; c < 4; c++) {
        const t = M[r * 4 + c]; M[r * 4 + c] = M[pr * 4 + c]; M[pr * 4 + c] = t
      }
    const inv = 1 / M[r * 4 + r]
    for (let c = 0; c < 4; c++) M[r * 4 + c] *= inv
    for (let k = 0; k < 3; k++) {
      if (k == r) continue
      const f = M[k * 4 + r]
      if (f == 0) continue
      for (let c = 0; c < 4; c++) M[k * 4 + c] -= f * M[r * 4 + c]
    }
  }
  return [M[1 * 4 + 3], M[2 * 4 + 3]]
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
