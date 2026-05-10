// Per-thermal smooth core column fit. Treats each thermal segment as a
// continuous trajectory core(h) = (x(h), y(h)) parametrized by altitude
// rather than time. Fixes are aggregated into altitude bands so each
// altitude votes once regardless of how slowly the pilot traversed it.
//
// Within each band:
//   - lift-weighted COM (anchor for that altitude)
//   - lift-weighted consensus gradient direction (refinement signal)
//   - total lift-weight (band's confidence)
//
// Across bands, fit a cubic polynomial in altitude per axis:
//
//   x(h) = ax + bx·δ + cx·δ² + dx·δ³        (δ = h - h0)
//   y(h) = ay + by·δ + cy·δ² + dy·δ³
//
// in a single 8-parameter linear LSQ that combines:
//   - per-band COM observations (one (x, y) constraint per band, decoupled)
//   - per-band gradient ray (one constraint per band, couples x and y)
//   - L2 smoothness penalty on cubic and quadratic coefficients
//
// Cubic captures linear wind drift, gentle column curvature, and slight
// tilt asymmetry. Smoothness penalty prevents the cubic term from
// over-fitting noise in extreme-altitude bands. Per-fix coreX/coreY is
// the polynomial evaluated at track.ele[i] minus the pilot's air-frame
// position (so coreX/Y stay offsets-from-pilot like the other models).
//
// R and W extracted per altitude band as the median of per-fix
// estimates via the Gaussian lift profile W·exp(-ρ²/R²), then
// linearly interpolated per-fix by altitude.
//
// Pilot positions are in air-mass frame; same wind-corrected steps as
// gradCore/tikCore/lsqCore/coreModel.

const WINDOW_HALF      = 10                // 2*N+1 fixes for per-fix gradient plane fit
const BAND_HEIGHT_M    = 25                // altitude band size (m) for aggregation
const SMOOTH_LAMBDA_Q  = 0                 // L2 penalty on quadratic coeffs (m² · 1/m⁴)
const SMOOTH_LAMBDA_C  = 1e6               // L2 penalty on cubic coeffs (m² · 1/m⁶)
const COM_WEIGHT       = 0.2               // per-band COM observation weight scale (point constraints, 2 eqs per band)
const GRADIENT_WEIGHT  = 1.0               // per-fix gradient ray weight scale (line constraints, 1 eq per fix)
const MIN_BANDS        = 3                 // need this many bands with COM to fit at all
const MIN_WINDOW_FIXES = 5
const MIN_GRAD_MAG     = 0.005
const R_RHO_MIN        = 15
const W_MIN            = 0.3
const R_FALLBACK       = 80
const R_MIN_OUT        = 20
const R_MAX_OUT        = 500
const R_SCALE          = 1.0
const R_MIN_FIXES      = 3

const R_EARTH          = 6371000
const MIN_FIXES        = 4
const SINK_CONST       = 1.5


export const estimateCoreCol = track => {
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

  // Air-frame pilot positions in local meters from segment start.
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

  const liftFloor = computeLiftFloor(netto)

  // Per-fix gradient via local plane fit. Same shape as gradCore — used
  // here for per-band consensus gradient direction, not per-fix rays.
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

  // Aggregate to altitude bands for the COM observation only. Each band
  // b stores total lift weight (W = Σ wt) and lift-weighted COM. Gradient
  // observations are NOT band-aggregated — collapsing many gradient rays
  // to one consensus ray per band loses the triangulation that locates
  // the core on the line. Per-fix rays at different pilot positions but
  // similar altitudes do triangulate (see the gradient accumulation loop
  // further down).
  const ele = track.ele
  let altMin = +Infinity, altMax = -Infinity
  for (let k = 0; k < m; k++) {
    const e = ele[a2 + k]
    if (!Number.isFinite(e)) continue
    if (e < altMin) altMin = e
    if (altMax < e) altMax = e
  }
  if (!Number.isFinite(altMin) || altMax - altMin < BAND_HEIGHT_M) return

  const nBands = Math.max(1, Math.floor((altMax - altMin) / BAND_HEIGHT_M))
  const bands = new Array(nBands)
  for (let bi = 0; bi < nBands; bi++) {
    bands[bi] = {h: altMin + (bi + 0.5) * BAND_HEIGHT_M, W: 0, cmX: 0, cmY: 0}
  }

  for (let k = 0; k < m; k++) {
    const e = ele[a2 + k]
    if (!Number.isFinite(e)) continue
    const lj = netto[k] - liftFloor
    if (!(lj > 0)) continue
    const wt = lj * lj
    let bi = Math.floor((e - altMin) / BAND_HEIGHT_M)
    if (bi < 0) bi = 0
    if (nBands <= bi) bi = nBands - 1
    const band = bands[bi]
    band.W   += wt
    band.cmX += wt * px[k]
    band.cmY += wt * py[k]
  }

  let nValid = 0
  for (const band of bands) {
    if (band.W <= 0) {band.valid = false; continue}
    band.valid = true
    band.cmX /= band.W
    band.cmY /= band.W
    nValid++
  }
  if (nValid < MIN_BANDS) return

  // Cubic polynomial LSQ. Variables c = [ax, bx, cx, dx, ay, by, cy, dy].
  const h0 = (altMin + altMax) / 2
  const A = new Float64Array(64)             // 8x8 row-major
  const r = new Float64Array(8)

  const accum = (row, rhs, wt) => {
    for (let i = 0; i < 8; i++) {
      const wri = wt * row[i]
      r[i] += wri * rhs
      for (let j = 0; j < 8; j++) A[i * 8 + j] += wri * row[j]
    }
  }
  const rowCOMx = (d) => [1, d, d * d, d * d * d, 0, 0, 0, 0]
  const rowCOMy = (d) => [0, 0, 0, 0, 1, d, d * d, d * d * d]
  const rowGrad = (d, nx, ny) => [
    -ny, -ny * d, -ny * d * d, -ny * d * d * d,
     nx,  nx * d,  nx * d * d,  nx * d * d * d,
  ]

  // Per-band COM observations: each altitude votes once.
  for (const band of bands) {
    if (!band.valid) continue
    const δ = band.h - h0
    accum(rowCOMx(δ), band.cmX, band.W * COM_WEIGHT)
    accum(rowCOMy(δ), band.cmY, band.W * COM_WEIGHT)
  }

  // Per-fix gradient ray observations: each fix anchored at its OWN
  // pilot position p_i in its OWN gradient direction n_i. Many such
  // rays from different positions per altitude triangulate the core.
  // Lift² weighting amplifies strong-lift fixes (which also have
  // cleaner gradients per the Gaussian lift profile).
  for (let k = 0; k < m; k++) {
    if (!ok[k]) continue
    const e = ele[a2 + k]
    if (!Number.isFinite(e)) continue
    const lj = netto[k] - liftFloor
    if (!(lj > 0)) continue
    const wt = lj * lj
    const mag = Math.hypot(gx[k], gy[k])
    const nx = gx[k] / mag
    const ny = gy[k] / mag
    const rhs = -ny * px[k] + nx * py[k]
    const δ = e - h0
    accum(rowGrad(δ, nx, ny), rhs, wt * GRADIENT_WEIGHT)
  }

  // L2 smoothness penalties on quadratic (c) and cubic (d) coefficients.
  A[2 * 8 + 2] += SMOOTH_LAMBDA_Q
  A[6 * 8 + 6] += SMOOTH_LAMBDA_Q
  A[3 * 8 + 3] += SMOOTH_LAMBDA_C
  A[7 * 8 + 7] += SMOOTH_LAMBDA_C

  const c = solve8x8(A, r)
  if (!c) return

  // Per-band R and W from the median of per-fix back-projected
  // estimates via the Gaussian lift profile W·exp(-ρ²/R²), using the
  // smoothed core position at the band's altitude.
  const bandR = new Array(nBands).fill(NaN)
  const bandW = new Array(nBands).fill(NaN)
  for (let bi = 0; bi < nBands; bi++) {
    if (!bands[bi].valid) continue
    const δ  = bands[bi].h - h0
    const xc = c[0] + c[1] * δ + c[2] * δ * δ + c[3] * δ * δ * δ
    const yc = c[4] + c[5] * δ + c[6] * δ * δ + c[7] * δ * δ * δ

    const r2est = []
    const wEstA = []     // candidate W estimates assuming Rband
    let maxW = 0
    for (let k = 0; k < m; k++) {
      const e = ele[a2 + k]
      if (!Number.isFinite(e)) continue
      let bj = Math.floor((e - altMin) / BAND_HEIGHT_M)
      if (bj < 0) bj = 0
      if (nBands <= bj) bj = nBands - 1
      if (bj != bi) continue
      const w = netto[k]
      if (Number.isFinite(w) && maxW < w) maxW = w
      if (w < W_MIN) continue
      const dx = px[k] - xc, dy = py[k] - yc
      const rho = Math.hypot(dx, dy)
      if (R_RHO_MIN <= rho && ok[k]) {
        const mag = Math.hypot(gx[k], gy[k])
        const est = 2 * w * rho / mag
        if (Number.isFinite(est) && 0 < est) r2est.push(est)
      }
    }
    let Rband = R_FALLBACK
    if (R_MIN_FIXES <= r2est.length) {
      r2est.sort((a, b) => a - b)
      Rband = Math.sqrt(r2est[r2est.length >> 1])
      if (Rband < R_MIN_OUT) Rband = R_MIN_OUT
      if (R_MAX_OUT < Rband) Rband = R_MAX_OUT
    }
    bandR[bi] = Math.min(Rband * R_SCALE, R_MAX_OUT)

    const r2 = Rband * Rband
    for (let k = 0; k < m; k++) {
      const e = ele[a2 + k]
      if (!Number.isFinite(e)) continue
      let bj = Math.floor((e - altMin) / BAND_HEIGHT_M)
      if (bj < 0) bj = 0
      if (nBands <= bj) bj = nBands - 1
      if (bj != bi) continue
      const w = netto[k]
      if (w < W_MIN) continue
      const dx = px[k] - xc, dy = py[k] - yc
      const d2 = dx * dx + dy * dy
      if (r2 < d2) continue
      const est = w * Math.exp(d2 / r2)
      if (Number.isFinite(est) && 0 < est) wEstA.push(est)
    }
    if (R_MIN_FIXES <= wEstA.length) {
      wEstA.sort((a, b) => a - b)
      bandW[bi] = wEstA[wEstA.length >> 1]
    } else bandW[bi] = maxW > 0 ? maxW : 0.5
  }

  // Per-fix output. Position from the smoothed cubic; R and W linearly
  // interpolated between adjacent valid bands.
  for (let k = 0; k < m; k++) {
    const e = ele[a2 + k]
    if (!Number.isFinite(e)) continue
    const i = a2 + k
    const δ  = e - h0
    const xc = c[0] + c[1] * δ + c[2] * δ * δ + c[3] * δ * δ * δ
    const yc = c[4] + c[5] * δ + c[6] * δ * δ + c[7] * δ * δ * δ
    coreX[i] = xc - px[k]
    coreY[i] = yc - py[k]

    // Linearly interpolate band R, W. Find bracketing valid bands.
    const t = (e - altMin) / BAND_HEIGHT_M - 0.5
    let lo = Math.floor(t), hi = lo + 1
    if (lo < 0) {lo = 0; hi = 0}
    if (nBands - 1 < hi) {hi = nBands - 1; lo = hi}
    while (0 <= lo && !Number.isFinite(bandR[lo])) lo--
    while (hi < nBands && !Number.isFinite(bandR[hi])) hi++
    let R, W
    if (0 <= lo && hi < nBands && lo != hi) {
      const span = hi - lo
      const f = (t - lo) / span
      R = bandR[lo] * (1 - f) + bandR[hi] * f
      W = bandW[lo] * (1 - f) + bandW[hi] * f
    } else if (0 <= lo) {R = bandR[lo]; W = bandW[lo]}
    else if (hi < nBands) {R = bandR[hi]; W = bandW[hi]}
    else continue
    if (!Number.isFinite(R) || !Number.isFinite(W)) continue

    coreStrength[i] = W
    coreRadius[i]   = R
    const dx = xc - px[k], dy = yc - py[k]
    const d2 = dx * dx + dy * dy
    const ev = W * Math.exp(-d2 / (R * R))
    // Uniform per-fix variance: this model fits a single smooth column
    // for the whole thermal so per-fix uncertainty isn't separately
    // computed. Renderer reads `1/coreVar` as the knot-bridging weight,
    // and would skip every fix where coreVar <= 0; use 1 so knots get
    // uniform weight at this fix's altitude.
    coreVar[i]   = 1
    coreResid[i] = ev - netto[k]
  }
}


// 8x8 linear solve via Gauss elimination with partial pivoting.
// Mutates A and r in place; returns r (solution) or null on singular.
const solve8x8 = (A, r) => {
  for (let p = 0; p < 8; p++) {
    let pi = p, pv = Math.abs(A[p * 8 + p])
    for (let k = p + 1; k < 8; k++) {
      const v = Math.abs(A[k * 8 + p])
      if (pv < v) {pv = v; pi = k}
    }
    if (pv < 1e-9) return null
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


// p20 of positive netto values, same as gradCore/tikCore.
const computeLiftFloor = netto => {
  const pos = []
  for (let i = 0; i < netto.length; i++)
    if (netto[i] > 0) pos.push(netto[i])
  if (pos.length < 5) return 0
  pos.sort((a, b) => a - b)
  return pos[Math.floor(pos.length * 0.20)]
}


// Local plane fit w(p) ≈ a + g_x·(p_x - cx) + g_y·(p_y - cy) over
// [lo, hi]. Returns [g_x, g_y] or null. Same as gradCore.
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
  // Normal equations for [a, g_x, g_y]:
  //   [n  sX  sY] [a  ]   [sW ]
  //   [sX sXX sXY][g_x] = [sWX]
  //   [sY sXY sYY][g_y]   [sWY]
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


// Same wind-trim and air-step helpers as gradCore.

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
