// Tikhonov-regularized gradient triangulation. Same per-fix gradient
// rays as gradCore, plus a soft anchor at the lift-weighted COM of
// pilot positions in the same window. The core estimate solves
//
//   (A + λI) c = b + λ · COM
//
// where (A, b) are the standard gradient-triangulation normal equations
// (minimizing Σ wt_j · perp(c, ray_j)²) and COM = Σ wt_j · p_j / Σ wt_j
// is the lift-weighted centroid of pilot positions. λ = sumW · ALPHA
// scales the anchor strength against the gradient pull (tr(A) = sumW
// for unit-direction rays). ALPHA ≥ 0.5 makes COM the dominant signal
// and reduces gradient triangulation to a local refinement around it.
//
// Why this exists: pure gradient triangulation (gradCore) tends to
// drift in regions of weak/noisy lift gradient even with lift weighting,
// because every ray contributes some directional information. The COM
// is robust to gradient noise (it's a position average, not a derivative)
// and naturally points to where strong-lift fixes accumulated. The
// regularizer bounds how far the gradient can pull the answer from
// where the strong lift actually is.
//
// W and R extraction unchanged from gradCore (median of per-fix
// estimates via the Gaussian lift profile W·exp(-ρ²/R²), using the
// same lift floor).
//
// Pilot positions are in the air-mass frame; same wind-corrected steps
// as gradCore/lsqCore/coreModel.
//
// Output writes the same track fields as estimateCoreGrad (coreX,
// coreY, coreStrength, coreRadius, coreVar, coreResid).

const WINDOW_HALF      = 10                // 2*N+1 fixes in local fit (~21s @ 1Hz)
const SLIDE_HALF       = 180               // ±fixes for position triangulation window
const W_HALF           = 45                // ±fixes for strength (W) estimation — narrow so W can vary along the climb
const TUKEY_ALPHA      = 0.5               // outer 25% of window tapers; inner 50% flat
const ANCHOR_ALPHA     = 1.0               // λ = sumW · ANCHOR_ALPHA, the COM regularization strength relative to gradient pull. 0 = pure gradCore. 0.5 = equal pull. 1.0 = COM has 2× pull. Higher = COM dominates more.
const MIN_WINDOW_FIXES = 5                 // need this many to fit a plane
const MIN_GRAD_MAG     = 0.005             // m/s per m; below = noise, drop ray
const MIN_RAYS         = 4                 // triangulation needs this many
const R_RHO_MIN        = 15                // skip near-core fixes (R formula degenerate)
const W_MIN            = 0.3               // skip negative/weak netto in R/W extraction
const R_FALLBACK       = 80                // when extraction fails
const R_MIN_OUT        = 20
const R_MAX_OUT        = 500
const R_SCALE          = 1.0              // post-hoc scaling on stored coreRadius
const R_MIN_FIXES      = 3                 // need this many estimates to take median

const R_EARTH          = 6371000
const MIN_FIXES        = 4
const G                = 9.80665
const POLAR_A          = 0.001
const POLAR_B          = 3.1
const FALLBACK_V       = 10
const MIN_V            = 6
const R_VARIO          = 0.7
const SINK_CONST       = 1.5               // m/s; constant sink approximation for paraglider thermalling


export const estimateCoreTik = track => {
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

  // Per-thermal lift floor for the position-fit weighting. Shifts the
  // weight curve so each thermal's weakest-lift fixes contribute zero,
  // giving consistent within-thermal emphasis on the strongest-lift
  // fixes regardless of absolute thermal strength. p20 of positive
  // netto: robust against single noisy minimum, still aggressive
  // enough to make the bottom 20% of fixes contribute ~nothing.
  const liftFloor = computeLiftFloor(netto)

  // Pilot air-frame positions: p_0 = (0, 0), p_{k+1} = p_k + step_k.
  const px = new Float64Array(m)
  const py = new Float64Array(m)
  for (let k = 0; k < m - 1; k++) {
    px[k + 1] = px[k] + stepX[k]
    py[k + 1] = py[k] + stepY[k]
  }

  // Per-fix gradient via local plane fit. Each entry that survives
  // becomes one ray (origin p_k, direction g_k/|g_k|) for triangulation.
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

  // Sliding-window per-output-fix fit. For each output fix k, restrict
  // triangulation, R-median, and W-median to fixes within ±SLIDE_HALF.
  // Captures thermal evolution within a long segment instead of forcing
  // a single (W, R, xc, yc) on the whole thermal.
  for (let k = 0; k < m; k++) {
    const lo = Math.max(0,     k - SLIDE_HALF)
    const hi = Math.min(m - 1, k + SLIDE_HALF)
    fitWindow(a2, k, lo, hi, px, py, netto, liftFloor, gx, gy, ok,
              coreX, coreY, coreStrength, coreRadius, coreVar, coreResid)
  }
}


// Compute p20 of positive netto values (per-thermal lift floor for
// position-fit weighting). Returns 0 when too few positive samples.
const computeLiftFloor = netto => {
  const pos = []
  for (let i = 0; i < netto.length; i++)
    if (netto[i] > 0) pos.push(netto[i])
  if (pos.length < 5) return 0
  pos.sort((a, b) => a - b)
  return pos[Math.floor(pos.length * 0.20)]
}


// Fit (xc, yc, R, W) over fixes [lo..hi] and write the result into
// the per-fix output arrays at index a2 + k.
const fitWindow = (a2, k, lo, hi, px, py, netto, liftFloor, gx, gy, ok,
                   coreX, coreY, coreStrength, coreRadius, coreVar, coreResid) => {
  const i = a2 + k

  // Same gradient-triangulation accumulators (A, b) as gradCore, plus a
  // lift-weighted COM accumulator using the SAME weights, so the COM
  // anchor naturally emphasizes strong-lift fixes within this window.
  // Tukey taper applied identically. After the loop the position estimate
  // is solved as (A + λI) c = b + λ COM with λ = sumW · ANCHOR_ALPHA.
  const flatThr   = 1 - TUKEY_ALPHA
  const taperRate = Math.PI / TUKEY_ALPHA
  let A00 = 0, A01 = 0, A11 = 0
  let b0  = 0, b1  = 0
  let comX = 0, comY = 0, sumW = 0
  let nRays = 0
  for (let j = lo; j <= hi; j++) {
    if (!ok[j]) continue
    const lj = netto[j] - liftFloor
    if (!(lj > 0)) continue
    const x = Math.abs(j - k) / SLIDE_HALF
    const taper = x <= flatThr ? 1
                : 0.5 * (1 + Math.cos((x - flatThr) * taperRate))
    const wt = lj * lj * taper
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

  // Lift-weighted COM (anchor) and Tikhonov regularization. λ = sumW
  // · ANCHOR_ALPHA scales against the gradient pull (tr(A) = sumW for
  // unit-direction rays). The result is the pseudo-Bayesian blend of
  // "where strong lift accumulated" (COM) and "where the gradients
  // triangulate" (A, b).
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

  // R from gradient magnitudes within the window.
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

  // W (thermal strength) over a NARROW sub-window centered at fix k,
  // independent of the wide triangulation window above. Position is a
  // slowly-changing physical quantity (the core's air-frame location),
  // so wide averaging is appropriate; W changes meaningfully along the
  // climb and needs local sampling to capture variation. Use the same
  // (xc, yc, R) — those describe where/how big the core is here — and
  // sample netto over only ±W_HALF fixes.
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

  // Position uncertainty: trace(A⁻¹) · σ².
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

  // Output. coreX/Y are offsets from pilot at fix k to core (xc, yc).
  const dx = xc - px[k]
  const dy = yc - py[k]
  const e  = Math.exp(-(dx*dx + dy*dy) / r2)
  coreStrength[i] = W
  coreRadius[i]   = Math.min(R * R_SCALE, R_MAX_OUT)
  coreX[i]        = dx
  coreY[i]        = dy
  coreVar[i]      = xyVar
  coreResid[i]    = W * e - netto[k]
}


// Local plane fit w(p) ≈ a + g_x·(p_x - cx) + g_y·(p_y - cy) over the
// window [lo, hi] inclusive. Returns [g_x, g_y] or null on singular
// design matrix. Uses (px - cx, py - cy) as features so a is centered;
// keeps the 3x3 normal equations well-conditioned.
const fitLocalGradient = (px, py, netto, lo, hi, cx, cy) => {
  // Normal equations sums for [1, x, y] basis on centered coords.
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

  // Solve 3x3 symmetric system [n00 n01 n02; n01 n11 n12; n02 n12 n22] · [a, gx, gy] = [r0, r1, r2]
  // by Gauss elimination. We only need gx, gy, but it's easier to do
  // the full solve.
  const M = [
    n00, n01, n02, r0,
    n01, n11, n12, r1,
    n02, n12, n22, r2
  ]
  // Forward elim with partial pivoting.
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


// trimToWind / computeAirSteps / computeNettoRate: identical to
// coreModel.js and lsqCore.js. Duplicated for module independence; if
// we keep all three algorithms long-term these should be factored out.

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


// Constant-sink netto: track.climb is already smoothed by Track._analyse,
// and we approximate the polar sink by a single value. Drops the
// per-fix bank-angle correction (paraglider yaw rate is mostly noise),
// drops the kinetic-energy term (airspeed-derivative noise), and uses
// the smoothed climb signal directly. stepX/stepY are unused but kept
// in the signature to match the caller.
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
