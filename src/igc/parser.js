// Worker-side IGC pipeline. Steps:
//   1. IGCParser.parse(text) — full-resolution fixes (used as-is by the
//      XC scoring solver elsewhere)
//   2. fuse pressure + GPS altitude per fix
//   3. Kalman outlier filter (Track._filter, applied here so decimation
//      operates on already-clean data)
//   4. Douglas-Peucker decimation in 3D (lat/lon/ele in meters)
//   5. construct Track from the small clean set
//
// After this pipeline the Track's resolution IS the rendered/hover
// resolution; there's no separate render index.

import IGCParser from 'igc-parser'
import {Coord}   from './coord.js'
import {Track}   from './track.js'


// Perpendicular tolerance for Douglas-Peucker decimation, in meters.
// Drives the resolution of the entire post-load representation. Lower =
// finer detail and higher memory; higher = coarser hover/chart on glides.
// Thermal turn radii are 50-100m so anything up to ~30m preserves all
// thermaling visibly.
export const DECIMATE_EPSILON_M = 2

const NOT_SET_RE = /^\s*(not\s+set|n\/?a)?\s*$/i


// Parse the full text of an IGC file and return a Track.
export const parseIgc = (text, filename = null) => {
  const parsed = IGCParser.parse(text, {lenient: true})
  return trackFromParsed(parsed, filename)
}


// Build a Track from an already-parsed igc-parser result. Used in the
// worker so the same parsed object can be passed to the XC solver
// without re-tokenizing the IGC text.
export const trackFromParsed = (parsed, filename = null) => {
  const fixes = parsed.fixes || []
  if (!fixes.length) throw new Error('no B records in IGC file')

  const elev = fuseAltitudes(fixes)
  const full = fixes.map((f, i) =>
    Coord.deg(f.latitude, f.longitude, elev[i], new Date(f.timestamp)))

  const filtered  = Track._filter(full)
  const decimated = decimateCoords(filtered, DECIMATE_EPSILON_M)

  const opts = {filename}
  const setIf = (k, v) => {
    if (v && !NOT_SET_RE.test(String(v))) opts[k] = String(v).trim()
  }
  setIf('pilotName',   parsed.pilot)
  setIf('gliderType',  parsed.gliderType)
  setIf('gliderId',    parsed.registration || parsed.gliderId)
  if (parsed.loggerType) setIf('device', parsed.loggerType)

  const task = parsed.task
  if (task && task.points && task.points.length) {
    const tps = task.points.map(p => ({
      name:   p.name || '',
      coord:  Coord.deg(p.latitude, p.longitude, 0),
      radius: 0,
    }))
    opts.declaration = {name: 'Declaration', tps}
  }

  return new Track(decimated, opts)
}


// Fuse pressure and GPS altitudes per fix. Uses pressureWithOffset when
// both are present; falls back to whichever is available.
const fuseAltitudes = fixes => {
  const havePress = fixes.some(f => f.pressureAltitude != null && f.pressureAltitude != 0)
  const haveGps   = fixes.some(f => f.gpsAltitude      != null && f.gpsAltitude      != 0)
  if (havePress && haveGps) return pressureWithOffset(fixes)
  if (havePress)            return fixes.map(f => f.pressureAltitude || 0)
  return fixes.map(f => f.gpsAltitude || 0)
}


// 3D Douglas-Peucker over a Coord[] array. Returns the kept subset (a
// new array containing the same Coord references). Coordinates projected
// to a local equirectangular meter frame around the first coord so
// epsilon is in meters. Vertical included so pure thermal climbs aren't
// collapsed.
export const decimateCoords = (coords, epsilon) => {
  const n = coords.length
  if (n < 3) return coords.slice()
  const R = 6371008.7714
  const lat0 = coords[0].lat, lon0 = coords[0].lon
  const cosLat0 = Math.cos(lat0)
  const xs = new Float64Array(n)
  const ys = new Float64Array(n)
  const zs = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    const c = coords[i]
    xs[i] = (c.lon - lon0) * cosLat0 * R
    ys[i] = (c.lat - lat0) * R
    zs[i] = c.ele
  }
  const keep = new Uint8Array(n)
  keep[0] = 1
  keep[n - 1] = 1
  const eps2 = epsilon * epsilon
  const stack = [[0, n - 1]]
  while (stack.length) {
    const [a, b] = stack.pop()
    if (b - a < 2) continue
    const x1 = xs[a], y1 = ys[a], z1 = zs[a]
    const dx = xs[b] - x1, dy = ys[b] - y1, dz = zs[b] - z1
    const len2 = dx * dx + dy * dy + dz * dz || 1
    let maxD = 0, maxI = -1
    for (let i = a + 1; i < b; i++) {
      const ex = xs[i] - x1, ey = ys[i] - y1, ez = zs[i] - z1
      const t = (ex * dx + ey * dy + ez * dz) / len2
      const px = ex - t * dx, py = ey - t * dy, pz = ez - t * dz
      const d2 = px * px + py * py + pz * pz
      if (maxD < d2) {maxD = d2; maxI = i}
    }
    if (eps2 < maxD) {
      keep[maxI] = 1
      stack.push([a, maxI], [maxI, b])
    }
  }
  const out = []
  for (let i = 0; i < n; i++) if (keep[i]) out.push(coords[i])
  return out
}


// Build a smooth altitude series from pressure altitude shifted to track
// the GPS altitude in absolute reference. The offset b(t) is allowed to
// drift slowly (atmospheric pressure changes during the flight) but is
// stiff enough to reject GPS spikes. A scalar Kalman filter on the offset:
//
//   process: b_{k+1} = b_k + w,    var(w) per second = OFFSET_DRIFT_VAR
//   measure: z_k = gps_k - press_k = b_k + v,  var(v) = GPS_ELE_VAR
//
// Median-initialized so the warm-up state isn't fooled by an early run of
// bad GPS data.
const OFFSET_DRIFT_VAR = 0.0025  // m^2/s; ~0.05 m/s drift sigma
const GPS_ELE_VAR      = 100     // m^2; ~10 m sigma
const OFFSET_INIT_VAR  = 25      // m^2; 5m sigma after median init
const OFFSET_GATE      = 16      // 4 sigma

const pressureWithOffset = fixes => {
  const diffs = []
  for (const f of fixes)
    if (f.pressureAltitude && f.gpsAltitude)
      diffs.push(f.gpsAltitude - f.pressureAltitude)
  if (!diffs.length) return fixes.map(f => f.pressureAltitude || 0)
  diffs.sort((a, b) => a - b)
  const seed = diffs[diffs.length >> 1]

  let offset = seed
  let P      = OFFSET_INIT_VAR
  let prevTs = null
  return fixes.map(f => {
    const press = f.pressureAltitude || 0
    if (f.gpsAltitude) {
      const dt = prevTs ? (f.timestamp - prevTs) / 1000 : 0
      P += OFFSET_DRIFT_VAR * dt
      const innov = f.gpsAltitude - press - offset
      const S = P + GPS_ELE_VAR
      if (innov * innov / S < OFFSET_GATE) {
        const K = P / S
        offset += K * innov
        P      -= K * P
      }
      prevTs = f.timestamp
    }
    return press + offset
  })
}
