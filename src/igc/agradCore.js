// Per-thermal core position by gradient triangulation, agrad variant.
//
// Differences from gradCore.js:
//   - No lift floor: every positive-netto fix contributes weighted
//     only by its lift². Density correction handles the weak-lift-
//     density bias that the floor was previously suppressing.
//   - Altitude-density correction in fitWindow with power 0.5
//     (mild 1/√count weighting). Each fix's triangulation contribution
//     gets divided by √(count of fixes in same altitude bin), so a
//     band the pilot lingered in for 60s contributes less than its
//     fix count would otherwise dictate.
//   - Window size and density power empirically tuned via parameter
//     sweep on the snippet validation set. WINDOW_HALF=10 and
//     ALT_DENS_POWER=0.5 are the optima.

const WINDOW_HALF      = 10                // ±N fixes in local plane fit
const SLIDE_HALF       = 180
const W_HALF           = 45
const TUKEY_ALPHA      = 0.5
const MIN_WINDOW_FIXES = 5
const MIN_GRAD_MAG     = 0.005
const MIN_RAYS         = 4
const R_RHO_MIN        = 15
const W_MIN            = 0.3
const R_FALLBACK       = 80
const R_MIN_OUT        = 20
const R_MAX_OUT        = 500
const R_SCALE          = 1.0
const R_MIN_FIXES      = 3
const ALT_BIN_M        = 10                // altitude-density bin width
const ALT_DENS_POWER   = 0.5               // mild 1/√count weighting

const R_EARTH          = 6371000
const MIN_FIXES        = 4
const R_VARIO          = 0.7
const SINK_CONST       = 1.5


export const estimateCoreAGrad = track => {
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

  // Altitude-density weights: per-fix weight = 1 / count^ALT_DENS_POWER
  // where count is fixes-in-same-altitude-bin. Mild ALT_DENS_POWER=0.5
  // softens dense bands without over-penalizing.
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

  // Per-fix gradient via local plane fit over fixed ±WINDOW_HALF window.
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
    nRays++
  }
  if (nRays < MIN_RAYS) return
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


// Unweighted least-squares plane fit over [lo,hi] centered at (cx,cy).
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
    n01 += x;          n02 += y
    n11 += x * x;      n12 += x * y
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
