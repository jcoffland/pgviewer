// IGC analysis pipeline. Steps:
//   1. IGCParser.parse(text) — full-resolution fixes (used as-is by the
//      XC scoring solver elsewhere)
//   2. fuse pressure + GPS altitude per fix
//   3. Kalman outlier filter (Track._filter, applied here so decimation
//      operates on already-clean data)
//   4. construct Track from the clean fixes (this triggers thermal /
//      glide / dive segmentation, climb/speed/TEC derivation, bounds)
//   5. wind estimation per active WindModel
//   6. circle membership detection (used by thermal-core fits)
//   7. thermal-core estimation per active ThermalModel
//   8. Douglas-Peucker decimation in 3D (lat/lon/ele in meters)
//
// After this pipeline the Track's resolution IS the rendered/hover
// resolution; there's no separate render index.

import IGCParser from 'igc-parser'
import {Coord}             from './coord.js'
import {Track}             from './track.js'
import {computeDecimateMask} from './utils.js'
import {WindModel}  from '../wind/windModel.js'
import {CosfitModel} from '../wind/cosfit.js'
import {detectCircleMembership} from './circleDetect.js'
import {FlowModel}  from '../thermals/flow.js'
import {TgradModel} from '../thermals/tgrad.js'
import {WharModel}  from '../thermals/whar.js'


// Perpendicular tolerance for Douglas-Peucker decimation, in meters.
// Drives the resolution of the entire post-load representation. Lower =
// finer detail and higher memory; higher = coarser hover/chart on glides.
// Thermal turn radii are 50-100m so anything up to ~30m preserves all
// thermaling visibly.
export const DECIMATE_EPSILON_M = 2

const NOT_SET_RE = /^\s*(not\s+set|n\/?a)?\s*$/i

const CORE_FIELD_KEYS = ['coreX', 'coreY', 'coreStrength',
                         'coreRadius', 'coreVar', 'coreResid']

const WIND_FIELD_KEYS = ['windX', 'windY', 'windVar', 'airSpeed']


// Production defaults: which wind / thermal models the app runs at
// parse time. flow / tgrad / whar are the active thermal set; cosfit
// is the only active wind model. Diagnostic-only subclasses (Id /
// Pkfit / Naive thermal, Vfit / Mean / Resampled wind) live in their
// modules but are not invoked here — validators import them
// separately and pass their own factory lists.
//
// Each entry is a factory `(track) => new Model(track)` so the
// pipeline can construct fresh per-track instances.
export const defaultWindModels = [
  track => new CosfitModel(track),
]

export const defaultThermalModels = [
  track => ({model: new FlowModel(track),  wind: 'cosfit'}),
  track => ({model: new TgradModel(track), wind: 'cosfit'}),
  track => ({model: new WharModel(track),  wind: 'cosfit'}),
]


// Parse the full text of an IGC file, run the analysis pipeline, and
// return a Track. See `analyzeTrack` for the `pipelineOpts` shape.
export const analyzeIgc = (text, filename = null, pipelineOpts) => {
  const parsed = IGCParser.parse(text, {lenient: true})
  return analyzeTrack(parsed, filename, pipelineOpts)
}


// Run the analysis pipeline on an already-parsed igc-parser result.
// Used in the worker so the same parsed object can be passed to the
// XC solver without re-tokenizing the IGC text.
//
// pipelineOpts.windModels:    array of factories (track) => WindModel
//                             (defaults to defaultWindModels)
// pipelineOpts.thermalModels: array of factories (track) => {model, wind}
//                             (defaults to defaultThermalModels)
// Validators override these to evaluate diagnostic models alongside the
// production set.
export const analyzeTrack = (parsed, filename = null, pipelineOpts = {}) => {
  const fixes = parsed.fixes || []
  if (!fixes.length) throw new Error('no B records in IGC file')

  const elev = fuseAltitudes(fixes)
  const full = fixes.map((f, i) =>
    Coord.deg(f.latitude, f.longitude, elev[i], new Date(f.timestamp)))

  const filtered = Track._filter(full)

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

  // Build at full resolution so analysis (climb, thermals, etc.) sees
  // every fix, then decimate the resulting typed arrays for transport.
  const track = new Track(filtered, opts)

  // Thermal models to run, each paired with a wind estimator. Order is
  // the cycle order in the UI; first is default. Override via
  // pipelineOpts.thermalModels for validation.
  const thermalFactories = pipelineOpts.thermalModels || defaultThermalModels
  const ACTIVE_MODELS = thermalFactories.map(f => f(track))

  // Wind models to run. Order matters: first entry is canonical
  // (aliased to track.windX/Y/...). Override via pipelineOpts.windModels.
  const windFactories = pipelineOpts.windModels || defaultWindModels
  const ACTIVE_WIND_MODELS = windFactories.map(f => f(track))

  track.windModels = []
  for (const wm of ACTIVE_WIND_MODELS) {
    wm.estimate()
    track.windModels.push({
      name: wm.constructor.modelName,
      ...snapshotWindFields(track),
    })
  }
  WindModel.writeFields(track, track.windModels[0])

  // Per-fix circle membership; core fits use this to ignore non-circling
  // fixes (head/tail entry/exit, drift between circling phases).
  detectCircleMembership(track)

  track.thermalModels = []
  for (const {model, wind} of ACTIVE_MODELS) {
    const wm = track.windModels.find(w => w.name == wind)
    if (!wm) throw new Error(`wind algo not estimated: ${wind}`)
    track.windX = wm.windX
    track.windY = wm.windY
    model.estimate()
    track.thermalModels.push({
      name: `${model.constructor.modelName} ${wind}`,
      ...snapshotCoreFields(track),
    })
  }
  // Restore canonical wind to first windModels entry.
  const canon0   = track.windModels[0]
  track.windX    = canon0.windX
  track.windY    = canon0.windY

  // Alias canonical fields to the first model so legacy reads work.
  applyThermalModelByIndex(track, 0)

  track.decimate(DECIMATE_EPSILON_M)
  return track
}


// Snapshot the canonical core-field arrays so a subsequent estimator
// can overwrite them without disturbing this snapshot.
const snapshotCoreFields = track => {
  const out = {}
  for (const k of CORE_FIELD_KEYS) out[k] = track[k]
  return out
}


// Same idea for wind fields.
const snapshotWindFields = track => {
  const out = {}
  for (const k of WIND_FIELD_KEYS) out[k] = track[k]
  return out
}


// Copy the i-th thermal model's fields into the canonical track.coreX/...
// positions so legacy renderer reads work. Exported for reuse from App.vue.
export const applyThermalModelByIndex = (track, i) => {
  const m = track.thermalModels?.[i]
  if (!m) return
  for (const k of CORE_FIELD_KEYS) track[k] = m[k]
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
// 3D Douglas-Peucker decimation of a Coord[]. Thin wrapper over
// computeDecimateMask. Kept for any external callers / tests that
// operate on Coord[] directly.
export const decimateCoords = (coords, epsilon) => {
  const n = coords.length
  if (n < 3) return coords.slice()
  const lat = new Float64Array(n)
  const lon = new Float64Array(n)
  const ele = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    lat[i] = coords[i].lat
    lon[i] = coords[i].lon
    ele[i] = coords[i].ele
  }
  const keep = computeDecimateMask(lat, lon, ele, epsilon)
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
