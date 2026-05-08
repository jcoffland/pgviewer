// Per-thermal Gaussian core fit by Gauss-Newton least squares. Same
// model as coreModel.js (observation netto = W·exp(-ρ²/R²) with
// ρ² = (px - xc)² + (py - yc)²) but fit as a single batch over each
// thermal segment instead of recursive EKF + RTS.
//
// Per segment we estimate one (W, R, xc, yc) — time-stationary — using
// every fix in the segment in one shot. No forward-pass overconfidence
// to fight, no entry-bias, no per-step jitter. R-degeneracy is handled
// with a soft prior pulling R toward R_PRIOR; when the data carries
// real radius information the prior is overruled.
//
// Pilot positions are in the air-mass frame (cumulative wind-corrected
// steps from the segment's first fix). Same frame the EKF uses; same
// netto observations.
//
// Output writes the same track fields as estimateCore (coreX, coreY,
// coreStrength, coreRadius, coreVar, coreResid). W/R/xc/yc are
// constant within a segment; coreResid varies per fix.

const INIT_W           = 3.0
const INIT_R           = 80
const R_MIN            = 20
const R_MAX            = 300
const R_PRIOR          = 80                // soft prior pull
const R_PRIOR_WEIGHT   = 0.05              // residual std-dev for the prior
const W_PRIOR          = 2.5
const W_PRIOR_WEIGHT   = 0.02              // very mild — usually data dominates

const R_EARTH          = 6371000
const MIN_FIXES        = 4
const G                = 9.80665
const POLAR_A          = 0.001
const POLAR_B          = 3.1
const FALLBACK_V       = 10
const MIN_V            = 6
const R_VARIO          = 0.7              // matches coreModel.js, used for fallback sigma²

const MAX_ITER         = 25
const STEP_TOL         = 1e-3              // convergence on parameter step norm
const WINDOW_HALF      = 90                // ±fixes (≈ ±90s at 1 Hz)
const W_MIN_FLOOR      = 0.1               // lower bound on W during fit so


export const estimateCoreLSQ = track => {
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

  // Pilot air-frame positions: p_0 = (0, 0), p_{k+1} = p_k + step_k.
  const px = new Float64Array(m)
  const py = new Float64Array(m)
  for (let k = 0; k < m - 1; k++) {
    px[k + 1] = px[k] + stepX[k]
    py[k + 1] = py[k] + stepY[k]
  }

  // Mask: 1 where the pilot was actually circling (per detectCircleMembership).
  // Core fits ignore non-circling fixes — head/tail entry/exit and
  // straight-line drift between circling phases are not where the
  // single-Gaussian model applies. Without this mask, those fixes pull
  // the fit toward W=0 / R=prior or to bbox corners.
  const inCircle = track.inCircle
  const mask = new Uint8Array(m)
  let nCirc = 0
  for (let k = 0; k < m; k++) {
    mask[k] = inCircle && inCircle[a2 + k] ? 1 : 0
    if (mask[k]) nCirc++
  }
  if (nCirc < MIN_FIXES) return

  // Bounding box over CIRCLING fixes only — non-circling head/tail can
  // drag the bbox far from where any thermal lives.
  let xLo = Infinity, xHi = -Infinity, yLo = Infinity, yHi = -Infinity
  for (let k = 0; k < m; k++) {
    if (!mask[k]) continue
    if (px[k] < xLo) xLo = px[k]; if (xHi < px[k]) xHi = px[k]
    if (py[k] < yLo) yLo = py[k]; if (yHi < py[k]) yHi = py[k]
  }
  const margin = 2 * R_MAX
  const bbox = {xLo: xLo - margin, xHi: xHi + margin,
                yLo: yLo - margin, yHi: yHi + margin}

  // Multi-start seed list: netto-weighted centroid (the original seed)
  // plus 8 perimeter points of the actual pilot bbox. Each seed runs
  // GN to convergence; we keep the lowest-RSS result. Belt-and-braces
  // against bad seeds — the clamp prevents wandering, the multi-start
  // diversifies the starting basin.
  // Centroid seed restricted to circling fixes.
  let seedCx = 0, seedCy = 0, wSum = 0
  for (let k = 0; k < m; k++) {
    if (!mask[k]) continue
    const w = Math.max(0, netto[k])
    seedCx += w * px[k]; seedCy += w * py[k]; wSum += w
  }
  if (1e-6 < wSum) {seedCx /= wSum; seedCy /= wSum}
  else {
    let mx = 0, my = 0
    for (let k = 0; k < m; k++) if (mask[k]) {mx += px[k]; my += py[k]}
    seedCx = mx / nCirc; seedCy = my / nCirc
  }
  const xMid = 0.5 * (xLo + xHi), yMid = 0.5 * (yLo + yHi)
  const seeds = [
    [seedCx, seedCy],
    [xLo, yLo],   [xHi, yLo],   [xLo, yHi],   [xHi, yHi],
    [xMid, yLo],  [xMid, yHi],  [xLo, yMid],  [xHi, yMid],
  ]

  const seedW = Math.max(INIT_W, ...findMaxNettoMasked(netto, mask, m))
  let best = null
  for (const [sx, sy] of seeds) {
    const r = runGN(px, py, netto, mask, m, sx, sy, seedW, INIT_R, bbox)
    if (r && (best == null || r.rss < best.rss)) best = r
  }
  if (!best) return
  const {W, R, xc, yc, rss, JtJ} = best

  const sigma2 = nCirc <= 4 ? R_VARIO * R_VARIO : rss / (nCirc - 4)
  const inv    = inv4(JtJ)
  // xyVar feeds the cylinder renderer's per-fix weight (1/var). It must
  // be finite and positive on every fix or the cylinder won't draw.
  // When inv4 succeeds and the (xc, yc) diagonals are well-defined
  // we use the proper Cramér-Rao value; otherwise fall back to sigma²
  // alone, which loses the Hessian-curvature scaling but keeps the
  // value meaningful (residual variance) and finite. That happens on
  // long segments where the single-Gaussian model fundamentally
  // doesn't apply and JtJ is near-singular — there the cylinder is
  // best treated as low-confidence rather than dropped entirely.
  let xyVar = NaN
  if (inv) {
    const v = sigma2 * (inv[10] + inv[15])
    if (Number.isFinite(v) && 0 < v) xyVar = v
  }
  if (!Number.isFinite(xyVar) || xyVar <= 0)
    xyVar = Number.isFinite(sigma2) && 0 < sigma2 ? sigma2 : R_VARIO * R_VARIO

  // Sliding-window fit per fix. The segment-level (W, R, xc, yc)
  // computed above gives a good seed for the FIRST window; each
  // subsequent window warm-starts from the previous window's result.
  // Adjacent windows overlap heavily, so the optimum moves smoothly
  // and warm-start typically converges in 2-3 iterations vs the ~10
  // it took the segment-level multi-start.
  //
  // Clamp uses the SEGMENT bbox, not the window-local bbox. The core
  // can legitimately sit outside the small region the pilot covered
  // in the last 30 seconds (the window) — e.g., pilot is currently
  // on the south side of a circle centered to the north. Window-local
  // clamping would incorrectly pull the core toward the pilot's
  // current arc and the fit would collapse to W=0.
  let prev = {W, R, xc, yc}
  for (let k = 0; k < m; k++) {
    const lo = Math.max(0,     k - WINDOW_HALF)
    const hi = Math.min(m - 1, k + WINDOW_HALF)
    const wm = hi - lo + 1
    const i  = a2 + k

    // Window-local mask: only keep circling fixes from the window.
    let nWin = 0
    for (let j = lo; j <= hi; j++) if (mask[j]) nWin++
    if (nWin < MIN_FIXES) {coreVar[i] = NaN; continue}

    const wpx   = px.subarray(lo, hi + 1)
    const wpy   = py.subarray(lo, hi + 1)
    const wne   = netto.subarray(lo, hi + 1)
    const wmask = mask.subarray(lo, hi + 1)
    const r = runGN(wpx, wpy, wne, wmask, wm, prev.xc, prev.yc, prev.W, prev.R, bbox)

    if (!r) {coreVar[i] = NaN; continue}
    const j = k - lo
    const dx = r.xc - wpx[j]
    const dy = r.yc - wpy[j]
    const e  = Math.exp(-(dx*dx + dy*dy) / (r.R * r.R))
    coreStrength[i] = r.W
    coreRadius[i]   = r.R
    coreX[i]        = dx
    coreY[i]        = dy
    coreVar[i]      = xyVar
    coreResid[i]    = r.W * e - wne[j]
    prev = {W: r.W, R: r.R, xc: r.xc, yc: r.yc}
  }
}


// Maximum value in `arr` skipping NaN; used to seed W from the data.
const findMaxNetto = arr => {
  let mx = -Infinity
  for (let i = 0; i < arr.length; i++)
    if (Number.isFinite(arr[i]) && mx < arr[i]) mx = arr[i]
  return [mx == -Infinity ? INIT_W : mx]
}


// Same but only considers fixes with mask[i] == 1.
const findMaxNettoMasked = (arr, mask, m) => {
  let mx = -Infinity
  for (let i = 0; i < m; i++)
    if (mask[i] && Number.isFinite(arr[i]) && mx < arr[i]) mx = arr[i]
  return [mx == -Infinity ? INIT_W : mx]
}


// One Gauss-Newton run from a given seed. Iterates to convergence (or
// MAX_ITER) with xc/yc clamped to bbox each step so the optimizer can't
// wander off into the flat tail of the Gaussian. Returns the final
// state and JtJ so the caller can compute parameter variance, plus the
// residual sum-of-squares for picking the best across multiple seeds.
// Returns null if the system became singular before any progress.
const runGN = (px, py, netto, mask, m, seedX, seedY, seedW, seedR, bbox) => {
  let W  = seedW
  let R  = seedR
  let xc = seedX
  let yc = seedY
  if (xc < bbox.xLo) xc = bbox.xLo; else if (bbox.xHi < xc) xc = bbox.xHi
  if (yc < bbox.yLo) yc = bbox.yLo; else if (bbox.yHi < yc) yc = bbox.yHi

  const JtJ = new Float64Array(16)
  const Jtr = new Float64Array(4)
  let JtJfinal = null
  for (let it = 0; it < MAX_ITER; it++) {
    JtJ.fill(0)
    Jtr.fill(0)
    const r2 = R * R
    for (let k = 0; k < m; k++) {
      if (!mask[k]) continue
      const dx = px[k] - xc
      const dy = py[k] - yc
      const rho2 = dx * dx + dy * dy
      const e    = Math.exp(-rho2 / r2)
      const pred = W * e
      const r    = pred - netto[k]
      const dW = e
      const dR = 2 * W * rho2 / (R * r2) * e
      const dxc = 2 * W * dx / r2 * e
      const dyc = 2 * W * dy / r2 * e
      JtJ[ 0] += dW  * dW;  JtJ[ 1] += dW  * dR
      JtJ[ 2] += dW  * dxc; JtJ[ 3] += dW  * dyc
                            JtJ[ 5] += dR  * dR
      JtJ[ 6] += dR  * dxc; JtJ[ 7] += dR  * dyc
                                                  JtJ[10] += dxc * dxc
      JtJ[11] += dxc * dyc
                                                              JtJ[15] += dyc * dyc
      Jtr[0] += dW  * r
      Jtr[1] += dR  * r
      Jtr[2] += dxc * r
      Jtr[3] += dyc * r
    }
    JtJ[ 5]  += R_PRIOR_WEIGHT
    Jtr[1]  += R_PRIOR_WEIGHT * (R - R_PRIOR)
    JtJ[ 0]  += W_PRIOR_WEIGHT
    Jtr[0]  += W_PRIOR_WEIGHT * (W - W_PRIOR)
    JtJ[ 4] = JtJ[ 1]
    JtJ[ 8] = JtJ[ 2]; JtJ[ 9] = JtJ[ 6]
    JtJ[12] = JtJ[ 3]; JtJ[13] = JtJ[ 7]; JtJ[14] = JtJ[11]
    JtJ[ 0] *= 1.001; JtJ[ 5] *= 1.001
    JtJ[10] *= 1.001; JtJ[15] *= 1.001
    JtJfinal = new Float64Array(JtJ)

    const inv = inv4(JtJ)
    if (!inv) break
    const dW  = -(inv[ 0]*Jtr[0] + inv[ 1]*Jtr[1] + inv[ 2]*Jtr[2] + inv[ 3]*Jtr[3])
    const dR  = -(inv[ 4]*Jtr[0] + inv[ 5]*Jtr[1] + inv[ 6]*Jtr[2] + inv[ 7]*Jtr[3])
    const dXc = -(inv[ 8]*Jtr[0] + inv[ 9]*Jtr[1] + inv[10]*Jtr[2] + inv[11]*Jtr[3])
    const dYc = -(inv[12]*Jtr[0] + inv[13]*Jtr[1] + inv[14]*Jtr[2] + inv[15]*Jtr[3])
    W  += dW; R += dR; xc += dXc; yc += dYc
    if (R < R_MIN) R = R_MIN
    if (R_MAX < R) R = R_MAX
    if (W < W_MIN_FLOOR) W = W_MIN_FLOOR
    if (xc < bbox.xLo) xc = bbox.xLo; else if (bbox.xHi < xc) xc = bbox.xHi
    if (yc < bbox.yLo) yc = bbox.yLo; else if (bbox.yHi < yc) yc = bbox.yHi
    if (Math.hypot(dW, dR, dXc, dYc) < STEP_TOL) break
  }
  if (!JtJfinal) return null

  let rss = 0
  for (let k = 0; k < m; k++) {
    if (!mask[k]) continue
    const dx = px[k] - xc
    const dy = py[k] - yc
    const e  = Math.exp(-(dx*dx + dy*dy) / (R * R))
    const r  = W * e - netto[k]
    rss += r * r
  }
  return {W, R, xc, yc, rss, JtJ: JtJfinal}
}


// 4x4 matrix inverse by Gauss-Jordan with partial pivoting. Returns a
// fresh 16-element Float64Array, or null if singular. Operates on a
// copy — does not mutate input.
const inv4 = src => {
  const M = new Float64Array(32)
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 4; c++) M[r*8 + c] = src[r*4 + c]
    M[r*8 + 4 + r] = 1
  }
  for (let r = 0; r < 4; r++) {
    let pr = r, pv = Math.abs(M[r*8 + r])
    for (let k = r + 1; k < 4; k++) {
      const v = Math.abs(M[k*8 + r])
      if (pv < v) {pv = v; pr = k}
    }
    if (pv < 1e-15) return null
    if (pr != r)
      for (let c = 0; c < 8; c++) {
        const t = M[r*8 + c]; M[r*8 + c] = M[pr*8 + c]; M[pr*8 + c] = t
      }
    const inv = 1 / M[r*8 + r]
    for (let c = 0; c < 8; c++) M[r*8 + c] *= inv
    for (let k = 0; k < 4; k++) {
      if (k == r) continue
      const f = M[k*8 + r]
      if (f == 0) continue
      for (let c = 0; c < 8; c++) M[k*8 + c] -= f * M[r*8 + c]
    }
  }
  const out = new Float64Array(16)
  for (let r = 0; r < 4; r++)
    for (let c = 0; c < 4; c++) out[r*4 + c] = M[r*8 + 4 + c]
  return out
}


// trimToWind / computeAirSteps / computeNettoRate: identical to
// coreModel.js. Duplicated here so this module is self-contained for
// algorithm comparison; if we keep both algorithms long-term these
// should be factored into a shared module.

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
