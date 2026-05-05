// Per-fix thermal core estimation using a 4-state extended Kalman
// filter with RTS backward smoother. Adapted from ArduSoar (Tabor /
// Guilliard / Kolobov, IROS 2018) with paraglider-tuned defaults.
//
// State X = [W, R, x, y] in pilot's local east-north frame:
//   W = thermal core climb rate (m/s)
//   R = thermal radius parameter (m, Gaussian sigma)
//   x = core east of pilot (m)
//   y = core north of pilot (m)
//
// Observation: z_i = climb_i, with h(X) = W * exp(-(x^2+y^2)/R^2).
//
// State transition between fix i and i+1:
//   W' = W,  R' = R,  x' = x - dx_air,  y' = y - dy_air
// where (dx_air, dy_air) is the pilot's motion through the air mass
// (ground motion minus wind drift, ArduSoar's simplification assuming
// the thermal advects with the wind). Jacobian F is identity.
//
// Forward EKF stores predicted and filtered (X, P) per fix, then a
// backward RTS sweep produces smoothed estimates.


// ArduSoar paraglider-tuned process and measurement noise. ArduSoar's
// shipped defaults (Q1=0.001, Q2=0.03, R=0.45) are tuned for an RC
// sailplane with a quiet vario that has already centered the thermal.
// For our use the pilot is actively *finding* the thermal and W can
// change as the pilot moves through the column, so Q_W is bumped up
// by ~50x; Q_RXY and R_VARIO are also bumped for paraglider-grade
// vario noise and sloppier circling than an autopilot.
export const Q_W       = 0.05        // strength std (m/s) per step
export const Q_RXY     = 0.1         // radius/position std (m) per step
export const R_VARIO   = 0.7         // vario std (m/s)

// Initial state and covariance, applied at start of each segment.
// INIT_W is in netto-rate units (the air's vertical velocity), which is
// raw climb plus aircraft sink rate (~1.5 m/s in turn) - so ~3 m/s for
// a typical paraglider thermal entry.
const INIT_W           = 3.0
const INIT_R           = 80          // typical paraglider thermal radius
const INIT_W_VAR       = 0.0049      // ArduSoar default
const INIT_R_VAR       = 2500        // ArduSoar default
const INIT_XY_VAR      = 300         // ArduSoar default

const INIT_AHEAD       = 30          // place core 30m ahead of pilot at start

// Hard bounds on R after each update. Without these the EKF can drive
// R toward zero (math blows up) or to absurd values on bad data.
const R_MIN            = 20
const R_MAX            = 300

const R_EARTH          = 6371000
const MIN_FIXES        = 4
const G                = 9.80665

// Paraglider polar coefficients. Sink (m/s) as a function of airspeed
// V (m/s) and bank angle phi (rad):
//   sink(V, phi) = POLAR_A * V^3 + POLAR_B / (V * cos^2(phi))
// Calibrated to a representative modern EN-B/C wing:
//   trim straight (V=10): 1.31 m/s, top straight (V=14): 2.9 m/s.
// In a 35deg banked turn at trim: ~1.5 m/s. Modern paragliders only;
// older (10+ years) wings are noticeably less efficient, would need
// larger POLAR_A. Intent is to make this user-configurable later.
const POLAR_A          = 0.001
const POLAR_B          = 3.1
const FALLBACK_V       = 10          // m/s, used when track.airSpeed[i] is NaN
const MIN_V            = 6           // floor on airspeed for polar (no div-zero)


// Mutates track in place: adds coreX, coreY, coreStrength, coreRadius,
// coreVar, coreResid Float32Array fields of length n. Values are NaN
// outside thermal segments and where wind cannot be determined.
//   coreResid[i] = h(state) - netto_observed
// is the model-vs-data fit; |coreResid| consistently above ~1 m/s
// across a segment indicates the Gaussian model is a poor fit (e.g.
// ridge-augmented lift, multi-core thermal) and other outputs should
// be treated with low confidence.
export const estimateCore = track => {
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


// Run forward EKF + RTS smoother over thermal segment [a, b] inclusive.
// Trims segment ends where wind is unrecoverable.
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

  // Forward pass: store predicted (a priori) and filtered (a posteriori)
  // X and P at every step. Allocated per-segment; segments are short
  // (typically tens to hundreds of fixes) so this is cheap.
  const Xp = new Float64Array(m * 4)
  const Pp = new Float64Array(m * 16)
  const Xf = new Float64Array(m * 4)
  const Pf = new Float64Array(m * 16)

  // Initial state. Core placed INIT_AHEAD meters in the pilot's heading
  // direction at segment start. ArduSoar does the same with 5m. We use
  // a larger offset because paraglider thermals are wider; without it,
  // observation jacobians for x,y are zero on the first update and only
  // W,R absorb the residual, which biases R toward extreme values.
  const headX = stepX[0], headY = stepY[0]
  const headLen = Math.hypot(headX, headY)
  let initX = 0, initY = 0
  if (1e-3 < headLen) {
    initX = INIT_AHEAD * headX / headLen
    initY = INIT_AHEAD * headY / headLen
  }
  Xf[0] = INIT_W; Xf[1] = INIT_R; Xf[2] = initX; Xf[3] = initY
  setDiag4(Pf, 0, INIT_W_VAR, INIT_R_VAR, INIT_XY_VAR, INIT_XY_VAR)

  // For symmetry of indexing, store Xp[0]/Pp[0] = Xf[0]/Pf[0]; smoother
  // does not use the first prediction since fix 0 has no predecessor.
  copy4(Xf,  0, Xp, 0)
  copy16(Pf, 0, Pp, 0)
  ekfUpdate(Xf, 0, Pf, 0, netto[0])

  for (let k = 1; k < m; k++) {
    const x4  = k * 4
    const p16 = k * 16
    // Predict from previous filtered state. F = I, so P_pred = P_prev + Q.
    copy4(Xf, (k - 1) * 4, Xp, x4)
    Xp[x4 + 2] -= stepX[k - 1]
    Xp[x4 + 3] -= stepY[k - 1]
    copy16(Pf, (k - 1) * 16, Pp, p16)
    addQ(Pp, p16)
    // Update with observation.
    copy4(Xp,  x4,  Xf, x4)
    copy16(Pp, p16, Pf, p16)
    ekfUpdate(Xf, x4, Pf, p16, netto[k])
  }

  // Backward RTS smoother. Last fix's smoothed value equals filtered.
  const C      = new Float64Array(16)
  const tmpA   = new Float64Array(16)
  const tmpB   = new Float64Array(16)
  const tmpInv = new Float64Array(16)
  for (let k = m - 2; 0 <= k; k--) {
    const x4   = k * 4
    const p16  = k * 16
    const x4n  = (k + 1) * 4
    const p16n = (k + 1) * 16
    // C = Pf_k * inv(Pp_{k+1}). With F = I, no transpose needed.
    inv4(Pp, p16n, tmpInv)
    mul4(Pf, p16, tmpInv, 0, C, 0)
    // X_smooth_k = Xf_k + C * (X_smooth_{k+1} - Xp_{k+1})
    const d0 = Xf[x4n + 0] - Xp[x4n + 0]
    const d1 = Xf[x4n + 1] - Xp[x4n + 1]
    const d2 = Xf[x4n + 2] - Xp[x4n + 2]
    const d3 = Xf[x4n + 3] - Xp[x4n + 3]
    Xf[x4 + 0] += C[ 0]*d0 + C[ 1]*d1 + C[ 2]*d2 + C[ 3]*d3
    Xf[x4 + 1] += C[ 4]*d0 + C[ 5]*d1 + C[ 6]*d2 + C[ 7]*d3
    Xf[x4 + 2] += C[ 8]*d0 + C[ 9]*d1 + C[10]*d2 + C[11]*d3
    Xf[x4 + 3] += C[12]*d0 + C[13]*d1 + C[14]*d2 + C[15]*d3
    // P_smooth_k = Pf_k + C * (P_smooth_{k+1} - Pp_{k+1}) * C^T
    sub4(Pf, p16n, Pp, p16n, tmpA, 0)
    mul4 (C,  0,   tmpA, 0,  tmpB, 0)
    mulT4(tmpB, 0, C,    0,  tmpA, 0)
    add4 (Pf, p16, tmpA, 0,  Pf,   p16)
  }

  for (let k = 0; k < m; k++) {
    const i  = a2 + k
    const x4 = k * 4
    const W  = Xf[x4 + 0]
    const R  = clamp(Xf[x4 + 1], R_MIN, R_MAX)
    const x  = Xf[x4 + 2]
    const y  = Xf[x4 + 3]
    const predicted = W * Math.exp(-(x*x + y*y) / (R*R))
    coreStrength[i] = W
    coreRadius[i]   = R
    coreX[i]        = x
    coreY[i]        = y
    coreVar[i]      = Pf[k * 16 + 10] + Pf[k * 16 + 15]
    coreResid[i]    = predicted - netto[k]
  }
}


// Single EKF observation update at index off (state) and poff (covar).
// Mirrors ArduSoar's ExtendedKalmanFilter::update inlined for our flat
// array layout.
const ekfUpdate = (X, off, P, poff, z) => {
  const W = X[off + 0]
  const R = X[off + 1]
  const x = X[off + 2]
  const y = X[off + 3]
  if (R < 1e-3) return
  const r2 = R * R
  const rho2 = x * x + y * y
  const expon = Math.exp(-rho2 / r2)
  const z1 = W * expon
  const H0 = expon
  const H1 = 2 * W * rho2 / (R * r2) * expon
  const H2 = -2 * W * x / r2 * expon
  const H3 = -2 * W * y / r2 * expon
  const P12_0 = P[poff + 0]*H0 + P[poff + 1]*H1 + P[poff + 2]*H2 + P[poff + 3]*H3
  const P12_1 = P[poff + 4]*H0 + P[poff + 5]*H1 + P[poff + 6]*H2 + P[poff + 7]*H3
  const P12_2 = P[poff + 8]*H0 + P[poff + 9]*H1 + P[poff +10]*H2 + P[poff +11]*H3
  const P12_3 = P[poff +12]*H0 + P[poff +13]*H1 + P[poff +14]*H2 + P[poff +15]*H3
  const S = H0*P12_0 + H1*P12_1 + H2*P12_2 + H3*P12_3 + R_VARIO * R_VARIO
  if (S < 1e-12) return
  const invS = 1 / S
  const K0 = P12_0 * invS, K1 = P12_1 * invS
  const K2 = P12_2 * invS, K3 = P12_3 * invS
  const resid = z - z1
  X[off + 0] += K0 * resid; X[off + 1] += K1 * resid
  X[off + 2] += K2 * resid; X[off + 3] += K3 * resid
  // Clamp R to keep EKF numerics sane. ArduSoar lets it run free; we
  // can't, because paraglider data is noisier and bad updates happen.
  if (X[off + 1] < R_MIN) X[off + 1] = R_MIN
  if (R_MAX < X[off + 1]) X[off + 1] = R_MAX
  // P -= K * P12^T (rank-1 update)
  P[poff + 0] -= K0 * P12_0; P[poff + 1] -= K0 * P12_1
  P[poff + 2] -= K0 * P12_2; P[poff + 3] -= K0 * P12_3
  P[poff + 4] -= K1 * P12_0; P[poff + 5] -= K1 * P12_1
  P[poff + 6] -= K1 * P12_2; P[poff + 7] -= K1 * P12_3
  P[poff + 8] -= K2 * P12_0; P[poff + 9] -= K2 * P12_1
  P[poff +10] -= K2 * P12_2; P[poff +11] -= K2 * P12_3
  P[poff +12] -= K3 * P12_0; P[poff +13] -= K3 * P12_1
  P[poff +14] -= K3 * P12_2; P[poff +15] -= K3 * P12_3
  forceSym4(P, poff)
}


// Find longest contiguous sub-range of [a, b] where wind is recoverable
// at both endpoints. Interior gaps are tolerated; computeAirSteps
// interpolates across them. Returns [null, null] if no usable range.
const trimToWind = (track, a, b) => {
  const wx = track.windX
  let i = a
  while (i <= b && !Number.isFinite(wx[i])) i++
  if (b < i) return [null, null]
  let j = b
  while (a <= j && !Number.isFinite(wx[j])) j--
  return [i, j]
}


// Air-relative pilot step per pair (i, i+1). Wind interpolated linearly
// across NaN gaps using bracketing valid values.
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
    if (b < nxt) { wxi[k] = wx[prev]; wyi[k] = wy[prev]; continue }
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


// Netto rate (the air's vertical velocity at the pilot's location, m/s)
// per fix in [a, b]. This is what the Gaussian thermal model expects as
// observation; track.climb is biased low by aircraft sink rate. Compute:
//   netto = dh/dt + v*dv/dt/g + sink_polar(v, phi)
// where v is airspeed and phi is bank angle estimated from yaw rate.
// Both kinetic-energy and polar-sink corrections use a centered-difference
// estimate; missing airspeed falls back to FALLBACK_V. Returns Float64Array
// length m = b - a + 1.
const computeNettoRate = (track, a, b, stepX, stepY) => {
  const ele = track.ele, t = track.t, aspd = track.airSpeed
  const m = b - a + 1
  const out = new Float64Array(m)
  // For each interior fix, dh/dt centered, dv/dt centered, yaw rate from
  // the air-step vectors (already wind-corrected: stepX[k] is air-frame
  // displacement i->i+1).
  for (let k = 0; k < m; k++) {
    const i = a + k
    // Time deltas with neighbour bounds.
    const iPrev = 0 < k ? i - 1 : i
    const iNext = k < m - 1 ? i + 1 : i
    const dt = t[iNext] - t[iPrev]
    if (dt < 1e-6) { out[k] = 0; continue }
    const dh = (ele[iNext] - ele[iPrev]) / dt

    // Airspeed for kinetic and polar terms.
    let v = aspd ? aspd[i] : NaN
    if (!Number.isFinite(v) || v < MIN_V) v = FALLBACK_V

    // Kinetic-energy rate: v * dv/dt / g.
    let vPrev = aspd ? aspd[iPrev] : NaN
    let vNext = aspd ? aspd[iNext] : NaN
    if (!Number.isFinite(vPrev)) vPrev = v
    if (!Number.isFinite(vNext)) vNext = v
    const dvdt = (vNext - vPrev) / dt
    const ke   = v * dvdt / G

    // Bank angle from yaw rate of air-frame velocity.
    // step indices: stepX[k-1] is i-1 -> i, stepX[k] is i -> i+1.
    // Use bracketing pair where available.
    let phi = 0
    if (0 < k && k < m - 1) {
      const ax = stepX[k - 1], ay = stepY[k - 1]
      const bx = stepX[k    ], by = stepY[k    ]
      const aLen = Math.hypot(ax, ay)
      const bLen = Math.hypot(bx, by)
      if (1e-3 < aLen && 1e-3 < bLen) {
        // Signed yaw rate: cross product / (|a|*|b|*dt) gives sin(dtheta)/dt
        // ≈ dtheta/dt for small angles. Use atan2 for robustness.
        const cross = ax * by - ay * bx
        const dot   = ax * bx + ay * by
        const dtheta = Math.atan2(cross, dot)
        const yawRate = dtheta / dt           // rad/s
        const tanPhi  = yawRate * v / G
        phi = Math.atan(tanPhi)
      }
    }

    // Polar sink. Bound bank to keep cos^2 from going to zero.
    let cosPhi = Math.cos(phi)
    if (cosPhi < 0.5) cosPhi = 0.5            // cap at 60 deg equivalent
    const cos2 = cosPhi * cosPhi
    const sink = POLAR_A * v * v * v + POLAR_B / (v * cos2)

    out[k] = dh + ke + sink
  }
  return out
}


// 4x4 helpers, flat row-major. Offsets in elements (multiples of 16).

const setDiag4 = (M, off, a, b, c, d) => {
  for (let i = 0; i < 16; i++) M[off + i] = 0
  M[off +  0] = a; M[off +  5] = b
  M[off + 10] = c; M[off + 15] = d
}

const copy4 = (s, so, d, doff) => {
  d[doff + 0] = s[so + 0]; d[doff + 1] = s[so + 1]
  d[doff + 2] = s[so + 2]; d[doff + 3] = s[so + 3]
}

const copy16 = (s, so, d, doff) => {
  for (let i = 0; i < 16; i++) d[doff + i] = s[so + i]
}

const addQ = (P, off) => {
  P[off +  0] += Q_W   * Q_W
  P[off +  5] += Q_RXY * Q_RXY
  P[off + 10] += Q_RXY * Q_RXY
  P[off + 15] += Q_RXY * Q_RXY
}

const add4 = (A, ao, B, bo, C, co) => {
  for (let i = 0; i < 16; i++) C[co + i] = A[ao + i] + B[bo + i]
}

const sub4 = (A, ao, B, bo, C, co) => {
  for (let i = 0; i < 16; i++) C[co + i] = A[ao + i] - B[bo + i]
}

// C = A * B
const mul4 = (A, ao, B, bo, C, co) => {
  for (let r = 0; r < 4; r++)
    for (let c = 0; c < 4; c++) {
      let s = 0
      for (let k = 0; k < 4; k++) s += A[ao + r*4 + k] * B[bo + k*4 + c]
      C[co + r*4 + c] = s
    }
}

// C = A * B^T
const mulT4 = (A, ao, B, bo, C, co) => {
  for (let r = 0; r < 4; r++)
    for (let c = 0; c < 4; c++) {
      let s = 0
      for (let k = 0; k < 4; k++) s += A[ao + r*4 + k] * B[bo + c*4 + k]
      C[co + r*4 + c] = s
    }
}

const forceSym4 = (P, off) => {
  for (let r = 0; r < 4; r++)
    for (let c = r + 1; c < 4; c++) {
      const a = (P[off + r*4 + c] + P[off + c*4 + r]) * 0.5
      P[off + r*4 + c] = a; P[off + c*4 + r] = a
    }
}

// Gauss-Jordan inverse with partial pivoting. Reads from src[soff..]
// (16 elements), writes inverse to dst[0..16]. Falls back to identity
// if singular (then RTS smoother just keeps filtered values).
const inv4 = (src, soff, dst) => {
  const M = new Float64Array(32)
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 4; c++) M[r*8 + c] = src[soff + r*4 + c]
    M[r*8 + 4 + r] = 1
  }
  for (let r = 0; r < 4; r++) {
    let pr = r, pv = Math.abs(M[r*8 + r])
    for (let k = r + 1; k < 4; k++) {
      const v = Math.abs(M[k*8 + r])
      if (pv < v) { pv = v; pr = k }
    }
    if (pv < 1e-15) {
      for (let i = 0; i < 16; i++) dst[i] = 0
      dst[0] = 1; dst[5] = 1; dst[10] = 1; dst[15] = 1
      return
    }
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
  for (let r = 0; r < 4; r++)
    for (let c = 0; c < 4; c++) dst[r*4 + c] = M[r*8 + 4 + c]
}

const clamp = (v, lo, hi) => v < lo ? lo : (hi < v ? hi : v)
