// Thin adapter around igc-parser. Builds a Track from the parsed result,
// keeping our pressure/GPS altitude fusion (igc-parser exposes both raw
// series but doesn't combine them).

import IGCParser from 'igc-parser'
import {Coord}   from './coord.js'
import {Track}   from './track.js'


const NOT_SET_RE = /^\s*(not\s+set|n\/?a)?\s*$/i


// Parse the full text of an IGC file and return a Track.
// `filename` is preserved on the Track for display.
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

  // Fuse pressure and GPS altitudes when both are present.
  const havePress = fixes.some(f => f.pressureAltitude != null && f.pressureAltitude != 0)
  const haveGps   = fixes.some(f => f.gpsAltitude      != null && f.gpsAltitude      != 0)
  let elev
  if (havePress && haveGps) elev = pressureWithOffset(fixes)
  else if (havePress)       elev = fixes.map(f => f.pressureAltitude || 0)
  else                      elev = fixes.map(f => f.gpsAltitude      || 0)

  const coords = fixes.map((f, i) =>
    Coord.deg(f.latitude, f.longitude, elev[i], new Date(f.timestamp)))

  const opts = {filename}
  const setIf = (k, v) => {
    if (v && !NOT_SET_RE.test(String(v))) opts[k] = String(v).trim()
  }
  setIf('pilotName',   parsed.pilot)
  setIf('gliderType',  parsed.gliderType)
  setIf('gliderId',    parsed.registration || parsed.gliderId)
  // igc-parser splits manufacturer + type already; recombine for display.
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

  return new Track(coords, opts)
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
