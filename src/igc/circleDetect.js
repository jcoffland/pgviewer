// Per-fix circle membership flag.
//
// The lenient thermal detector (track.js) brackets thermals by climb
// rate and includes the head/tail straight-line entry and exit. Core
// fits trained on those non-circling fixes are biased (the model tries
// to fit a Gaussian to a trajectory where the pilot wasn't sampling
// the lift gradient at all). To restrict core fits to fixes where the
// pilot is actually circling, we mark each fix with a 0/1 flag.
//
// Method: walk the segment with a sliding head. From each candidate
// head, advance until cumulative |track change| exceeds 360°. Apply
// the same quality and dt gates the wind estimator uses. If accepted,
// mark every fix in [head .. head+nUsed-1] as in-circle. Then advance
// head by 1 and continue (overlapping circles allowed; once a fix is
// 1 it stays 1).
//
// Result is a track-level Uint8Array with 1 wherever any qualifying
// circle covers that fix.

const MIN_CIRCLE_FIXES  = 5
const FULL_CIRCLE       = 2 * Math.PI - 0.4
const QUALITY_MAX_RATIO = 1.0
const MAX_DT_STEP       = 5.0
const MAX_DT_AVG        = 2.0


// Wrap angle to (-π, π].
const wrapPi = a => {
  let x = a
  while (x <= -Math.PI) x += 2 * Math.PI
  while (Math.PI < x)   x -= 2 * Math.PI
  return x
}


// Mark in-circle fixes for one thermal segment [a, b]. Mutates `flag`.
const markSegment = (a, b, t, trackHd, flag) => {
  const m = b - a + 1
  if (m < MIN_CIRCLE_FIXES) return

  const angRate = new Float64Array(m)
  for (let k = 1; k < m; k++) {
    const dt = t[a + k] - t[a + k - 1]
    if (dt <= 0) continue
    angRate[k] = wrapPi(trackHd[a + k] - trackHd[a + k - 1]) / dt
  }

  for (let head = 0; head <= m - MIN_CIRCLE_FIXES; head++) {
    let cum = 0, nUsed = 0
    for (let k = head + 1; k < m; k++) {
      cum += wrapPi(trackHd[a + k] - trackHd[a + k - 1])
      nUsed = k - head + 1
      if (Math.abs(cum) > FULL_CIRCLE) break
    }
    if (Math.abs(cum) <= FULL_CIRCLE) break
    if (nUsed < MIN_CIRCLE_FIXES) continue

    let sumRate = 0
    for (let k = 1; k < nUsed; k++) sumRate += angRate[head + k]
    const meanRate = sumRate / (nUsed - 1)
    if (Math.abs(meanRate) < 1e-6) continue
    let maxDev = 0
    for (let k = 1; k < nUsed; k++) {
      const d = Math.abs(angRate[head + k] - meanRate)
      if (maxDev < d) maxDev = d
    }
    if (QUALITY_MAX_RATIO <= maxDev / Math.abs(meanRate)) continue

    const dtAvg = (t[a + head + nUsed - 1] - t[a + head]) / (nUsed - 1)
    if (dtAvg <= 0 || MAX_DT_AVG < dtAvg) continue
    let maxStep = 0
    for (let k = 1; k < nUsed; k++) {
      const dt = t[a + head + k] - t[a + head + k - 1]
      if (maxStep < dt) maxStep = dt
    }
    if (MAX_DT_STEP < maxStep) continue

    for (let k = 0; k < nUsed; k++) flag[a + head + k] = 1
  }
}


// Compute trackHd[i] from successive ground velocities.
const computeTrackHeading = (track, cosLat0) => {
  const n = track.lat.length
  const out = new Float64Array(n)
  const R_E = 6371000
  for (let i = 0; i < n - 1; i++) {
    const dt = track.t[i + 1] - track.t[i]
    if (dt <= 0) {out[i] = i > 0 ? out[i - 1] : 0; continue}
    const gx = (track.lon[i + 1] - track.lon[i]) * cosLat0 * R_E
    const gy = (track.lat[i + 1] - track.lat[i])           * R_E
    out[i] = Math.atan2(gy, gx)
  }
  if (1 < n) out[n - 1] = out[n - 2]
  return out
}


// Mutates track to add track.inCircle (Uint8Array of length n).
export const detectCircleMembership = track => {
  const n = track.lat.length
  const flag = new Uint8Array(n)
  if (n < 2 || !track.thermals?.length) {track.inCircle = flag; return}
  const lat0    = track.lat[n >> 1]
  const cosLat0 = Math.cos(lat0)
  const trackHd = computeTrackHeading(track, cosLat0)
  for (const [a, b] of track.thermals) markSegment(a, b, track.t, trackHd, flag)
  track.inCircle = flag
}
