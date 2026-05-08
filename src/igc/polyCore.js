// Per-thermal core by quadratic surface fit. For each thermal segment
// fit a 6-coefficient bivariate quadratic to all (px, py, netto)
// points in one shot:
//
//   w(x, y) ≈ a + b·x + c·y + d·x² + e·x·y + f·y²
//
// Linear least squares — a single 6x6 normal-equations solve per
// segment. The core is the surface's stationary point (∇w = 0):
//
//   [2d  e ] [xc]   [-b]
//   [ e  2f] [yc] = [-c]
//
// Closed-form 2x2 solve. For a peak (rather than saddle or bowl) we
// require d < 0 AND 4df - e² > 0; otherwise the segment isn't a clean
// unimodal thermal and we bail.
//
// W at the core is just the surface value at (xc, yc). R follows from
// the local curvature: a Wharington bell W·exp(-ρ²/R²) has Hessian
// trace -4W/R² near the core, while the fitted surface has Hessian
// trace 2(d+f). Equating gives R² = -2W / (d+f).
//
// Compared to gradCore: this fits the entire surface in one solve
// instead of fitting per-fix gradients then triangulating. Simpler,
// closed-form, gives W and R "for free" from the same fit. No model
// assumption beyond local quadratic — accurate near the core for any
// smooth peak; degrades at large ρ (bell isn't quadratic out there).
// Pilot positions are in the air-mass frame; same netto observations.

const PEAK_DET_MIN     = 0                 // detH > 0 is the math; tighten only if numerics demand
const D_F_MAX          = 0                 // d + f < 0 for a peak
const R_MIN_OUT        = 20
const R_MAX_OUT        = 300
const W_MIN_OUT        = 0.1

const R_EARTH          = 6371000
const MIN_FIXES        = 6                 // need at least 6 for a 6-param fit
const G                = 9.80665
const POLAR_A          = 0.001
const POLAR_B          = 3.1
const FALLBACK_V       = 10
const MIN_V            = 6
const R_VARIO          = 0.7


export const estimateCorePoly = track => {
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

  // Center features around the segment centroid for numerical
  // conditioning. The 6x6 normal matrix gets badly scaled when x, y
  // are O(100m): x⁴ entries are O(10⁸) while constant entries are
  // O(1). Centering doesn't change the fitted curvature or the
  // location of the stationary point (it just shifts coordinates).
  let cx = 0, cy = 0
  for (let k = 0; k < m; k++) {cx += px[k]; cy += py[k]}
  cx /= m; cy /= m
  const xs = new Float64Array(m)
  const ys = new Float64Array(m)
  for (let k = 0; k < m; k++) {xs[k] = px[k] - cx; ys[k] = py[k] - cy}

  // Build 6x6 normal matrix N and 6x1 RHS r for [1, x, y, x², xy, y²].
  // N[i][j] = Σ φ_i(p_k)·φ_j(p_k);  r[i] = Σ φ_i(p_k)·netto_k.
  const N = new Float64Array(36)
  const r = new Float64Array(6)
  for (let k = 0; k < m; k++) {
    const x = xs[k], y = ys[k]
    const x2 = x * x, xy = x * y, y2 = y * y
    const phi = [1, x, y, x2, xy, y2]
    const w   = netto[k]
    for (let i = 0; i < 6; i++) {
      r[i] += phi[i] * w
      for (let j = 0; j <= i; j++) N[i * 6 + j] += phi[i] * phi[j]
    }
  }
  // Mirror lower triangle.
  for (let i = 0; i < 6; i++)
    for (let j = i + 1; j < 6; j++) N[i * 6 + j] = N[j * 6 + i]

  const coef = solve6(N, r)
  if (!coef) return
  const [aC, bC, cC, dC, eC, fC] = coef

  // Stationary point of a + bx + cy + dx² + exy + fy²:
  //   [2d e; e 2f] [xc; yc] = [-b; -c]
  const detH = 4 * dC * fC - eC * eC
  // Peak test: Hessian negative-definite ⇒ d < 0 AND detH > 0.
  if (D_F_MAX < dC + fC) return
  if (detH < PEAK_DET_MIN) return

  const xcLocal = (-2 * fC * bC +     eC * cC) / detH
  const ycLocal = (    eC * bC + -2 * dC * cC) / detH
  const xc = xcLocal + cx
  const yc = ycLocal + cy

  // W at the core in centered coords: surface value at (xcLocal, ycLocal).
  const xL2 = xcLocal * xcLocal
  const yL2 = ycLocal * ycLocal
  const W_raw = aC + bC * xcLocal + cC * ycLocal
              + dC * xL2 + eC * xcLocal * ycLocal + fC * yL2
  if (W_raw < W_MIN_OUT) return

  // R from curvature: bell trace = -4W/R², fitted trace = 2(d+f).
  // ⇒ R² = -2W / (d+f). d+f < 0 from the peak test so this is positive.
  const r2 = -2 * W_raw / (dC + fC)
  if (!(0 < r2)) return
  let R = Math.sqrt(r2)
  if (R < R_MIN_OUT) R = R_MIN_OUT
  if (R_MAX_OUT < R) R = R_MAX_OUT
  const W = W_raw

  // Position uncertainty from residual variance and Hessian curvature.
  // The position estimate's variance roughly scales as σ² / curvature,
  // taking the trace gives a scalar. Same conventions as LSQ/grad so
  // the cylinder renderer's per-fix weight thresholds carry over.
  let rss = 0
  for (let k = 0; k < m; k++) {
    const x = xs[k], y = ys[k]
    const pred = aC + bC * x + cC * y + dC * x * x + eC * x * y + fC * y * y
    const d = pred - netto[k]
    rss += d * d
  }
  const sigma2 = m <= 6 ? R_VARIO * R_VARIO : rss / (m - 6)
  // Hessian-based curvature scale: average of |2d| and |2f|.
  const curv  = Math.max(1e-6, -(dC + fC))
  const xyVar = sigma2 / curv
  const xyVarFinal = Number.isFinite(xyVar) && 0 < xyVar
    ? xyVar
    : R_VARIO * R_VARIO

  // Per-fix outputs. (xc, yc, W, R) constant per segment; stored
  // relative to pilot at each fix to match the EKF/LSQ/grad convention.
  const Rsq = R * R
  for (let k = 0; k < m; k++) {
    const i  = a2 + k
    const dx = xc - px[k]
    const dy = yc - py[k]
    const e  = Math.exp(-(dx*dx + dy*dy) / Rsq)
    coreStrength[i] = W
    coreRadius[i]   = R
    coreX[i]        = dx
    coreY[i]        = dy
    coreVar[i]      = xyVarFinal
    coreResid[i]    = W * e - netto[k]
  }
}


// 6x6 linear solve N·x = r by Gauss elimination with partial pivoting.
// Returns a fresh length-6 array, or null if singular. Operates on a
// copy of N and r.
const solve6 = (Nin, rin) => {
  const M = new Float64Array(42)              // 6x7 augmented
  for (let i = 0; i < 6; i++) {
    for (let j = 0; j < 6; j++) M[i * 7 + j] = Nin[i * 6 + j]
    M[i * 7 + 6] = rin[i]
  }
  for (let p = 0; p < 6; p++) {
    let pr = p, pv = Math.abs(M[p * 7 + p])
    for (let k = p + 1; k < 6; k++) {
      const v = Math.abs(M[k * 7 + p])
      if (pv < v) {pv = v; pr = k}
    }
    if (pv < 1e-12) return null
    if (pr != p)
      for (let c = 0; c < 7; c++) {
        const t = M[p * 7 + c]; M[p * 7 + c] = M[pr * 7 + c]; M[pr * 7 + c] = t
      }
    const inv = 1 / M[p * 7 + p]
    for (let c = 0; c < 7; c++) M[p * 7 + c] *= inv
    for (let k = 0; k < 6; k++) {
      if (k == p) continue
      const f = M[k * 7 + p]
      if (f == 0) continue
      for (let c = 0; c < 7; c++) M[k * 7 + c] -= f * M[p * 7 + c]
    }
  }
  const out = new Float64Array(6)
  for (let i = 0; i < 6; i++) out[i] = M[i * 7 + 6]
  return out
}


// trimToWind / computeAirSteps / computeNettoRate: identical to
// coreModel.js / lsqCore.js / gradCore.js. Duplicated for module
// independence.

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
  const ele = track.ele, t = track.t, aspd = track.airSpeed
  const m = b - a + 1
  const out = new Float64Array(m)
  for (let k = 0; k < m; k++) {
    const i = a + k
    const iPrev = 0 < k ? i - 1 : i
    const iNext = k < m - 1 ? i + 1 : i
    const dt = t[iNext] - t[iPrev]
    if (dt < 1e-6) {out[k] = 0; continue}
    const dh = (ele[iNext] - ele[iPrev]) / dt

    let v = aspd ? aspd[i] : NaN
    if (!Number.isFinite(v) || v < MIN_V) v = FALLBACK_V

    let vPrev = aspd ? aspd[iPrev] : NaN
    let vNext = aspd ? aspd[iNext] : NaN
    if (!Number.isFinite(vPrev)) vPrev = v
    if (!Number.isFinite(vNext)) vNext = v
    const dvdt = (vNext - vPrev) / dt
    const ke   = v * dvdt / G

    let phi = 0
    if (0 < k && k < m - 1) {
      const ax = stepX[k - 1], ay = stepY[k - 1]
      const bx = stepX[k    ], by = stepY[k    ]
      const aLen = Math.hypot(ax, ay)
      const bLen = Math.hypot(bx, by)
      if (1e-3 < aLen && 1e-3 < bLen) {
        const cross = ax * by - ay * bx
        const dot   = ax * bx + ay * by
        const dtheta = Math.atan2(cross, dot)
        const yawRate = dtheta / dt
        const tanPhi  = yawRate * v / G
        phi = Math.atan(tanPhi)
      }
    }

    let cosPhi = Math.cos(phi)
    if (cosPhi < 0.5) cosPhi = 0.5
    const cos2 = cosPhi * cosPhi
    const sink = POLAR_A * v * v * v + POLAR_B / (v * cos2)

    out[k] = dh + ke + sink
  }
  return out
}
