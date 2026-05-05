// Per-fix wind estimation via maximum-likelihood over a sliding window
// of ground-velocity vectors. Method follows Weinzierl et al. 2016
// (Ecology and Evolution, doi:10.1002/ece3.2585): for a window of n
// ground velocities and trial wind w, define airspeed magnitudes
//
//   alpha_i(w) = || g_i - w ||
//
// Model alpha as an AR(1) process with mean a and autocorrelation phi.
// The MLE for w minimizes the unexplained airspeed variance
//
//   s^2(w) = ( e_1^2 (1-phi^2) + sum_{i>=2} e_i^2 ) / (n-1)
//
// where  a_hat(w) = [alpha_1 + alpha_n + (1-phi) sum_{i=2..n-1} alpha_i]
//                 / [2 + (n-2)(1-phi)]   (eq. 6)
//        e_1     = alpha_1 - a_hat
//        e_i     = alpha_i - ((1-phi) a_hat + phi alpha_{i-1})
//
// The minimization is 2D and smooth; we solve with warm-started Newton
// (analytic gradient, finite-difference Hessian) and fall back to a
// coarse grid search when Newton fails or no warm start is available.
//
// A window's estimate is accepted only when:
//   - cumulative absolute heading change inside the window >= MIN_HEAD
//   - s^2 at the optimum < MAX_RESID
// otherwise NaN is written.

const R_EARTH       = 6371000

const WIND_PHI      = 0.3       // AR(1) airspeed autocorrelation
const WIND_WIN      = 31        // window length in fixes (centered)
const MIN_HEAD      = Math.PI   // 180 deg cumulative heading change required
const MAX_RESID     = 1.5       // (m/s)^2; reject high-residual fits
const MAX_WIND      = 25        // m/s; physical sanity bound on |w|
const MIN_AIRSPEED  = 5         // m/s; paraglider lower bound
const MAX_AIRSPEED  = 20        // m/s; paraglider upper bound (full bar)
const NEWTON_TOL    = 1e-4      // gradient norm cutoff
const NEWTON_MAX_IT = 20
const FD_EPS        = 0.05      // m/s, finite-diff step for Hessian
const GRID_HALF     = 20        // m/s, +/- search box for grid fallback
const GRID_STEP     = 4         // m/s, grid spacing


// Mutates track in place: adds windX, windY, windVar, airSpeed
// (Float32Array, length n, NaN where the fit was rejected).
export const estimateWind = track => {
  const n = track.lat.length
  const windX    = new Float32Array(n).fill(NaN)
  const windY    = new Float32Array(n).fill(NaN)
  const windVar  = new Float32Array(n).fill(NaN)
  const airSpeed = new Float32Array(n).fill(NaN)

  if (n < WIND_WIN) {
    track.windX = windX; track.windY = windY
    track.windVar = windVar; track.airSpeed = airSpeed
    return
  }

  // Per-fix ground-velocity components in local meters/sec, computed by
  // centered finite difference. Use a single projection origin (mid lat)
  // for the whole flight; over a few hundred km this is fine.
  const lat0    = midLat(track)
  const cosLat0 = Math.cos(lat0)
  const gx = new Float64Array(n)
  const gy = new Float64Array(n)
  computeGroundVelocity(track, lat0, cosLat0, gx, gy)

  const half = WIND_WIN >> 1
  let warm = null  // last successful (wx, wy)

  for (let i = half; i < n - half; i++) {
    const a = i - half
    const b = i + half + 1   // half-open

    // Cumulative heading change inside window (using air-frame would
    // require wind; ground-frame headings differ by an additive
    // constant per fix from air-frame, but cumulative *change* is the
    // same since wind is constant within the window).
    if (cumHeadingChange(gx, gy, a, b) < MIN_HEAD) {
      warm = null  // straight-flight stretch breaks warm-start chain
      continue
    }

    const seed = warm || gridSeed(gx, gy, a, b)
    const fit  = newton(gx, gy, a, b, seed)
    if (!fit || MAX_RESID < fit.s2) {
      warm = null
      continue
    }
    // Physical sanity: |wind| and recovered airspeed must be plausible.
    if (MAX_WIND < Math.hypot(fit.wx, fit.wy)) {
      warm = null
      continue
    }
    const aHat = fittedAirspeed(gx, gy, a, b, fit.wx, fit.wy)
    if (aHat < MIN_AIRSPEED || MAX_AIRSPEED < aHat) {
      warm = null
      continue
    }

    windX[i]    = fit.wx
    windY[i]    = fit.wy
    windVar[i]  = fit.s2
    // Per-fix airspeed: |ground velocity at i - wind|. This is the
    // value the hover panel will display. The AR(1) ML mean a_hat is
    // the same up to small AR(1) shrinkage, but per-fix is more
    // expressive (e.g. shows the small ~circle-phase modulation).
    airSpeed[i] = Math.hypot(gx[i] - fit.wx, gy[i] - fit.wy)
    warm = fit
  }

  track.windX    = windX
  track.windY    = windY
  track.windVar  = windVar
  track.airSpeed = airSpeed
}


const midLat = track => {
  const n = track.lat.length
  return track.lat[n >> 1]
}


// Centered finite-difference ground velocity, equirectangular projection.
const computeGroundVelocity = (track, lat0, cosLat0, gx, gy) => {
  const lat = track.lat
  const lon = track.lon
  const t   = track.t
  const n   = lat.length
  for (let i = 1; i < n - 1; i++) {
    const dt = t[i + 1] - t[i - 1]
    if (dt < 1e-6) continue
    gx[i] = (lon[i + 1] - lon[i - 1]) * cosLat0 * R_EARTH / dt
    gy[i] = (lat[i + 1] - lat[i - 1])           * R_EARTH / dt
  }
  // Endpoints: forward / backward diff, just so they have values for
  // any window that touches the edges (only happens for tiny tracks).
  if (1 < n) {
    const dt0 = t[1] - t[0]
    if (1e-6 < dt0) {
      gx[0] = (lon[1] - lon[0]) * cosLat0 * R_EARTH / dt0
      gy[0] = (lat[1] - lat[0])           * R_EARTH / dt0
    }
    const dtN = t[n - 1] - t[n - 2]
    if (1e-6 < dtN) {
      gx[n - 1] = (lon[n - 1] - lon[n - 2]) * cosLat0 * R_EARTH / dtN
      gy[n - 1] = (lat[n - 1] - lat[n - 2])           * R_EARTH / dtN
    }
  }
}


// Cumulative absolute heading-angle change in window [a, b).
const cumHeadingChange = (gx, gy, a, b) => {
  let cum  = 0
  let prev = Math.atan2(gy[a], gx[a])
  for (let i = a + 1; i < b; i++) {
    const cur = Math.atan2(gy[i], gx[i])
    let d = cur - prev
    while (d <  -Math.PI) d += 2 * Math.PI
    while (Math.PI <= d)  d -= 2 * Math.PI
    cum  += Math.abs(d)
    prev  = cur
  }
  return cum
}


// Mean ground-velocity in window: a reasonable seed when no warm-start.
// (The MLE for wind in the constant-airspeed limit is the centroid of
// the velocity-plane points, which is the mean.)
const meanSeed = (gx, gy, a, b) => {
  let sx = 0, sy = 0
  for (let i = a; i < b; i++) {sx += gx[i]; sy += gy[i]}
  const m = b - a
  return {wx: sx / m, wy: sy / m}
}


// Coarse grid search around mean, refined locally; used as a robust
// initial point when warm-start is unavailable. Returns {wx, wy}.
const gridSeed = (gx, gy, a, b) => {
  const c = meanSeed(gx, gy, a, b)
  let best = {wx: c.wx, wy: c.wy, s2: residual(gx, gy, a, b, c.wx, c.wy)}
  for (let dy = -GRID_HALF; dy <= GRID_HALF; dy += GRID_STEP)
    for (let dx = -GRID_HALF; dx <= GRID_HALF; dx += GRID_STEP) {
      const wx = c.wx + dx, wy = c.wy + dy
      const s2 = residual(gx, gy, a, b, wx, wy)
      if (s2 < best.s2) best = {wx, wy, s2}
    }
  return {wx: best.wx, wy: best.wy}
}


// Newton's method with line search. Returns {wx, wy, s2} or null.
const newton = (gx, gy, a, b, seed) => {
  let wx = seed.wx
  let wy = seed.wy
  for (let iter = 0; iter < NEWTON_MAX_IT; iter++) {
    const g = gradient(gx, gy, a, b, wx, wy)
    const gnorm = Math.hypot(g.gx, g.gy)
    if (gnorm < NEWTON_TOL) {
      return {wx, wy, s2: residual(gx, gy, a, b, wx, wy)}
    }

    // Finite-difference Hessian (2x2 symmetric).
    const e   = FD_EPS
    const gpx = gradient(gx, gy, a, b, wx + e, wy)
    const gmx = gradient(gx, gy, a, b, wx - e, wy)
    const gpy = gradient(gx, gy, a, b, wx, wy + e)
    const gmy = gradient(gx, gy, a, b, wx, wy - e)
    const h00 = (gpx.gx - gmx.gx) / (2 * e)
    const h11 = (gpy.gy - gmy.gy) / (2 * e)
    const h01 = ((gpx.gy - gmx.gy) / (2 * e)
               + (gpy.gx - gmy.gx) / (2 * e)) / 2

    // Newton step: dW = -H^{-1} g
    const det = h00 * h11 - h01 * h01
    if (Math.abs(det) < 1e-9) return null
    const dx = -( h11 * g.gx - h01 * g.gy) / det
    const dy = -(-h01 * g.gx + h00 * g.gy) / det

    // Backtracking line search on residual.
    const s2cur = residual(gx, gy, a, b, wx, wy)
    let step = 1
    let nx, ny, s2new
    for (let k = 0; k < 10; k++) {
      nx = wx + step * dx
      ny = wy + step * dy
      s2new = residual(gx, gy, a, b, nx, ny)
      if (s2new < s2cur) break
      step *= 0.5
    }
    if (!(s2new < s2cur)) return null
    wx = nx; wy = ny
  }
  return {wx, wy, s2: residual(gx, gy, a, b, wx, wy)}
}


// Recovered airspeed mean a_hat(w) (Weinzierl eq. 6) for sanity checking.
const fittedAirspeed = (gx, gy, a, b, wx, wy) => {
  const n = b - a
  const omp = 1 - WIND_PHI
  let first = 0, last = 0, interior = 0
  for (let i = a; i < b; i++) {
    const al = Math.hypot(gx[i] - wx, gy[i] - wy)
    if (i == a)         first    = al
    else if (i == b - 1) last    = al
    else                interior += al
  }
  return (first + last + omp * interior) / (2 + (n - 2) * omp)
}


// AR(1) airspeed-residual variance s^2(G, w) per Weinzierl eq. 7.
const residual = (gx, gy, a, b, wx, wy) => {
  const n = b - a
  if (n < 2) return Infinity
  const phi  = WIND_PHI
  const omp  = 1 - phi
  const omp2 = 1 - phi * phi

  // alpha_i and a_hat (eq. 6).
  let alphaPrev = 0
  let alphaFirst = 0
  let alphaLast  = 0
  let interiorSum = 0
  for (let i = a; i < b; i++) {
    const dx    = gx[i] - wx
    const dy    = gy[i] - wy
    const alpha = Math.hypot(dx, dy)
    if (i == a)         alphaFirst = alpha
    else if (i == b - 1) alphaLast = alpha
    else                interiorSum += alpha
    alphaPrev = alpha
  }
  void alphaPrev
  const aHat = (alphaFirst + alphaLast + omp * interiorSum)
             / (2 + (n - 2) * omp)

  // Residuals.
  let sumSq = 0
  alphaPrev = 0
  for (let i = a; i < b; i++) {
    const dx    = gx[i] - wx
    const dy    = gy[i] - wy
    const alpha = Math.hypot(dx, dy)
    if (i == a) {
      const e1 = alpha - aHat
      sumSq += e1 * e1 * omp2
    }
    else {
      const ei = alpha - (omp * aHat + phi * alphaPrev)
      sumSq += ei * ei
    }
    alphaPrev = alpha
  }
  return sumSq / (n - 1)
}


// Gradient of s^2 with respect to (wx, wy). Returns {gx, gy}.
//
// d alpha_i / d w = -(g_i - w) / alpha_i           (when alpha_i > 0)
// d a_hat / d w   = [d alpha_1 / d w + d alpha_n / d w
//                    + (1-phi) sum d alpha_i / d w] / [2 + (n-2)(1-phi)]
// e_1 = alpha_1 - a_hat;  d e_1 / d w = d alpha_1 / d w - d a_hat / d w
// e_i = alpha_i - (1-phi) a_hat - phi alpha_{i-1}  (i >= 2)
//   d e_i / d w = d alpha_i / d w
//                - (1-phi) d a_hat / d w
//                - phi d alpha_{i-1} / d w
// d s^2 / d w  = (2 / (n-1)) [ e_1 (1-phi^2) d e_1 / d w
//                              + sum_{i>=2} e_i d e_i / d w ]
const gradient = (gx, gy, a, b, wx, wy) => {
  const n = b - a
  const phi  = WIND_PHI
  const omp  = 1 - phi
  const omp2 = 1 - phi * phi
  const denom = 2 + (n - 2) * omp

  // Pass 1: collect alpha_i, d alpha_i / d w, and a_hat.
  const alpha  = new Float64Array(n)
  const dAdwx  = new Float64Array(n)  // d alpha_i / d wx
  const dAdwy  = new Float64Array(n)
  let interiorSum = 0
  for (let k = 0; k < n; k++) {
    const i  = a + k
    const dx = gx[i] - wx
    const dy = gy[i] - wy
    const al = Math.hypot(dx, dy)
    alpha[k] = al
    if (al < 1e-9) {
      dAdwx[k] = 0
      dAdwy[k] = 0
    }
    else {
      dAdwx[k] = -dx / al
      dAdwy[k] = -dy / al
    }
    if (k != 0 && k != n - 1) interiorSum += al
  }
  const aHat = (alpha[0] + alpha[n - 1] + omp * interiorSum) / denom
  // d a_hat / d w
  let sumDx = dAdwx[0] + dAdwx[n - 1]
  let sumDy = dAdwy[0] + dAdwy[n - 1]
  let intDx = 0, intDy = 0
  for (let k = 1; k < n - 1; k++) {intDx += dAdwx[k]; intDy += dAdwy[k]}
  const daHdwx = (sumDx + omp * intDx) / denom
  const daHdwy = (sumDy + omp * intDy) / denom

  // Pass 2: accumulate gradient.
  let g0 = 0, g1 = 0
  // i = 0 term
  {
    const e1 = alpha[0] - aHat
    const dEx = dAdwx[0] - daHdwx
    const dEy = dAdwy[0] - daHdwy
    g0 += omp2 * e1 * dEx
    g1 += omp2 * e1 * dEy
  }
  for (let k = 1; k < n; k++) {
    const ei  = alpha[k] - omp * aHat - phi * alpha[k - 1]
    const dEx = dAdwx[k] - omp * daHdwx - phi * dAdwx[k - 1]
    const dEy = dAdwy[k] - omp * daHdwy - phi * dAdwy[k - 1]
    g0 += ei * dEx
    g1 += ei * dEy
  }
  const scale = 2 / (n - 1)
  return {gx: g0 * scale, gy: g1 * scale}
}
