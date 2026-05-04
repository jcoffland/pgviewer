// Track: filtered, time-indexed flight log with derived analysis.

import {
  runs, runsWhere, condense, findFirstGe, incrDouglasPeucker, Bounds,
} from './utils.js'
import {Coord, greatCircleDistance, interpolateLL} from './coord.js'


export const UNKNOWN = 0
export const THERMAL = 1
export const GLIDE   = 2
export const DIVE    = 3


// Perpendicular tolerance, in meters, for the Douglas-Peucker decimation
// of the Cesium render polyline. Reduces GPU vertex count without
// touching the full-resolution analysis arrays. Thermal turn radii are
// 50-100m so anything up to ~30m preserves all thermaling visibly.
export const RENDER_EPSILON_M = 4


// Outlier filter parameters (constant-velocity Kalman per axis).
//
// PROCESS_VAR is the variance of unmodeled acceleration. A paraglider's
// real acceleration is rarely above 5 m/s^2, so sigma_a ~ 2 m/s^2 means
// q ~ 4 m^2/s^4. This sets how fast the filter's uncertainty grows when
// no measurement arrives.
//
// MEAS_VAR is the GPS measurement variance. Civilian GPS is ~5 m sigma
// horizontal, ~10 m vertical, so r = 25 m^2 and 100 m^2.
//
// GATE is the chi-squared threshold for rejection: a measurement whose
// Mahalanobis distance squared from the prediction exceeds GATE on any
// axis is treated as an outlier and discarded. 16 = 4 sigma, lenient
// enough to keep maneuvers, tight enough to drop most GPS spikes.
const PROCESS_VAR_HORIZ = 4
const PROCESS_VAR_VERT  = 4
const MEAS_VAR_HORIZ    = 25
const MEAS_VAR_VERT     = 100
const INIT_VEL_VAR      = 100   // m^2/s^2; initial velocity uncertainty
const GATE              = 16    // 4 sigma
const R_EARTH           = 6371000


// 1D constant-velocity Kalman filter. Tracks a single axis (position +
// velocity); used in triplicate (east, north, up) by Track._filter.
class Kalman1D {
  constructor(processVar, measVar) {
    this.q = processVar
    this.r = measVar
    this.x = 0     // position
    this.v = 0     // velocity
    // Covariance, row-major 2x2: [[a, b], [c, d]]
    this.P = [0, 0, 0, 0]
  }

  init(z) {
    this.x = z
    this.v = 0
    this.P = [this.r, 0, 0, INIT_VEL_VAR]
  }

  // Save/restore so a rejected measurement doesn't leave stale predictions.
  snapshot() {return [this.x, this.v, ...this.P]}
  restore(s) {this.x = s[0]; this.v = s[1]; this.P = s.slice(2)}

  // Propagate state and covariance forward by dt seconds.
  predict(dt) {
    this.x += this.v * dt
    const [a, b, c, d] = this.P
    const a1 = a + dt * (b + c) + dt * dt * d
    const b1 = b + dt * d
    const c1 = c + dt * d
    const d1 = d
    const dt2 = dt * dt
    const dt3 = dt2 * dt
    const dt4 = dt3 * dt
    this.P = [
      a1 + this.q * dt4 / 4,
      b1 + this.q * dt3 / 2,
      c1 + this.q * dt3 / 2,
      d1 + this.q * dt2,
    ]
  }

  // Mahalanobis distance squared between a measurement and the prediction.
  gate(z) {
    const innov = z - this.x
    const S = this.P[0] + this.r
    return innov * innov / S
  }

  // Standard scalar Kalman update for a position measurement.
  update(z) {
    const S = this.P[0] + this.r
    const k0 = this.P[0] / S
    const k1 = this.P[2] / S
    const innov = z - this.x
    this.x += k0 * innov
    this.v += k1 * innov
    const [a, b, c, d] = this.P
    this.P = [
      a - k0 * a,
      b - k0 * b,
      c - k1 * a,
      d - k1 * b,
    ]
  }
}


// Time-indexed flight log. Construct via `new Track(coords, opts)` where
// coords is a list of Coord with .dt set. The constructor filters obvious
// GPS errors and runs analysis.
//
// Bulk fix data is stored in parallel typed arrays (lat/lon: Float64Array
// of radians; ele: Float32Array of meters; t: Float64Array of unix
// seconds). Callers needing a Coord-like object can ask for one via
// track.coord(i); methods that just need scalars should read from the
// typed arrays directly.
export class Track {
  constructor(coords, opts = {}) {
    coords = Track._filter(coords)
    const n = coords.length
    this.lat = new Float64Array(n)
    this.lon = new Float64Array(n)
    this.ele = new Float32Array(n)
    this.t   = new Float64Array(n)
    for (let i = 0; i < n; i++) {
      this.lat[i] = coords[i].lat
      this.lon[i] = coords[i].lon
      this.ele[i] = coords[i].ele
      this.t[i]   = (coords[i].dt.getTime() / 1000) | 0
    }
    // Day offset: start of the UTC day at the first fix. Used by chart /
    // hover code to align flights from different days on a shared time-of-
    // day axis without altering absolute timestamps.
    this.dayOffset   = n ? this.t[0] - (this.t[0] % 86400) : 0
    this.filename    = opts.filename    || null
    this.pilotName   = opts.pilotName   || null
    this.gliderType  = opts.gliderType  || null
    this.gliderId    = opts.gliderId    || null
    this.device      = opts.device      || null
    this.remark      = opts.remark      || null
    this.declaration = opts.declaration || null
    this._analyse(20)
    this.renderIdx = this._decimate(RENDER_EPSILON_M)
  }


  // Number of fixes.
  get length() {return this.lat.length}


  // Materialise a Coord at index i. Allocates; avoid in tight loops where
  // direct typed-array reads suffice.
  coord(i) {
    return new Coord(this.lat[i], this.lon[i], this.ele[i],
                     new Date(this.t[i] * 1000))
  }


  // Convenience scalar accessors.
  latDeg(i) {return this.lat[i] * 180 / Math.PI}
  lonDeg(i) {return this.lon[i] * 180 / Math.PI}


  // Reject points that disagree with a constant-velocity Kalman prediction
  // by more than GATE sigma on any of east/north/up. The filter's variance
  // grows over rejected stretches so legitimate data after a gap is
  // accepted again.
  static _filter(coords) {
    if (!coords.length) return []

    // Project to local east/north meters around the first coord.
    const lat0 = coords[0].lat
    const lon0 = coords[0].lon
    const cosLat0 = Math.cos(lat0)
    const toEast  = c => R_EARTH * (c.lon - lon0) * cosLat0
    const toNorth = c => R_EARTH * (c.lat - lat0)

    const kE = new Kalman1D(PROCESS_VAR_HORIZ, MEAS_VAR_HORIZ)
    const kN = new Kalman1D(PROCESS_VAR_HORIZ, MEAS_VAR_HORIZ)
    const kZ = new Kalman1D(PROCESS_VAR_VERT,  MEAS_VAR_VERT)

    const out = []
    let prevDt = null
    for (const c of coords) {
      if (!out.length) {
        kE.init(toEast(c))
        kN.init(toNorth(c))
        kZ.init(c.ele)
        out.push(c)
        prevDt = c.dt
        continue
      }
      const dt = (c.dt - prevDt) / 1000
      if (dt <= 0) continue

      const sE = kE.snapshot()
      const sN = kN.snapshot()
      const sZ = kZ.snapshot()
      kE.predict(dt); kN.predict(dt); kZ.predict(dt)

      const ze = toEast(c)
      const zn = toNorth(c)
      const zz = c.ele
      if (GATE < kE.gate(ze) || GATE < kN.gate(zn) || GATE < kZ.gate(zz)) {
        kE.restore(sE); kN.restore(sN); kZ.restore(sZ)
        continue
      }
      kE.update(ze); kN.update(zn); kZ.update(zz)
      out.push(c)
      prevDt = c.dt
    }
    return out
  }


  // Coord at an arbitrary Date, by linear interpolation between samples.
  coordAt(dt) {
    const t = (dt.getTime() / 1000) | 0
    const ts = this.t, n = ts.length
    if (t < ts[0]) return this.coord(0)
    if (ts[n - 1] <= t) return this.coord(n - 1)
    const i = findFirstGe(ts, t)
    if (ts[i] == t) return this.coord(i)
    const delta = (t - ts[i - 1]) / (ts[i] - ts[i - 1])
    const [lat, lon, ele] = interpolateLL(
      this.lat[i - 1], this.lon[i - 1], this.ele[i - 1],
      this.lat[i],     this.lon[i],     this.ele[i], delta)
    return new Coord(lat, lon, ele, dt)
  }


  // Compute speed/climb/tec/progress series (sliding window of `dt` seconds)
  // and segment the flight into thermals, glides, and dives.
  _analyse(dt) {
    const n = this.lat.length
    if (n < 2) {
      this.bounds = {ele: new Bounds(0), time: new Bounds(0), t: new Bounds(0),
                     speed: new Bounds(0), climb: new Bounds(0), tec: new Bounds(0)}
      this.elevationData = false
      this.s = new Float32Array(0)
      this.totalDzPositive = 0
      this.maxDzPositive   = 0
      this.speed    = new Float32Array(0)
      this.climb    = new Float32Array(0)
      this.tec      = new Float32Array(0)
      this.progress = new Float32Array(0)
      this.thermals = []
      this.glides   = []
      this.dives    = []
      return
    }
    const lat = this.lat, lon = this.lon, ele = this.ele, ts = this.t
    const period = (ts[n - 1] - ts[0]) / n
    if (dt < 2 * period) dt = 2 * period

    this.bounds = {
      ele:  new Bounds(0),
      time: new Bounds([new Date(ts[0] * 1000), new Date(ts[n - 1] * 1000)]),
      t:    new Bounds([ts[0], ts[n - 1]]),
    }
    let eMin = ele[0], eMax = ele[0]
    for (let i = 1; i < n; i++) {
      if (ele[i] < eMin) eMin = ele[i]
      else if (eMax < ele[i]) eMax = ele[i]
    }
    this.bounds.ele.min = eMin
    this.bounds.ele.max = eMax
    this.elevationData = eMin != 0 || eMax != 0

    // Cumulative distance.
    this.s = new Float32Array(n)
    this.s[0] = 0
    for (let i = 1; i < n; i++)
      this.s[i] = this.s[i - 1] +
        greatCircleDistance(lat[i - 1], lon[i - 1], lat[i], lon[i])

    // Aggregate climb stats.
    this.totalDzPositive = 0
    this.maxDzPositive   = 0
    let minEle = ele[0]
    for (let i = 1; i < n; i++) {
      const dz = ele[i] - ele[i - 1]
      if (0 < dz) this.totalDzPositive += dz
      if (ele[i] < minEle) minEle = ele[i]
      else if (this.maxDzPositive < ele[i] - minEle)
        this.maxDzPositive = ele[i] - minEle
    }

    // Sliding-window speed, climb, total energy compensated climb, progress.
    this.speed    = new Float32Array(n - 1)
    this.climb    = new Float32Array(n - 1)
    this.tec      = new Float32Array(n - 1)
    this.progress = new Float32Array(n - 1)
    let i0 = 0
    let i1 = 0
    for (let i = 1; i < n; i++) {
      const t0 = (ts[i - 1] + ts[i]) / 2 - dt / 2
      while (ts[i0] <= t0) i0++

      let lat0, lon0, ele0, s0
      if (i0 == 0) {
        lat0 = lat[0]; lon0 = lon[0]; ele0 = ele[0]
        s0   = this.s[0]
      } else {
        const d = (t0 - ts[i0 - 1]) / (ts[i0] - ts[i0 - 1])
        ;[lat0, lon0, ele0] = interpolateLL(
          lat[i0 - 1], lon[i0 - 1], ele[i0 - 1],
          lat[i0],     lon[i0],     ele[i0], d)
        s0 = (1 - d) * this.s[i0 - 1] + d * this.s[i0]
      }

      const t1 = t0 + dt
      while (i1 < n && ts[i1] < t1) i1++

      let lat1, lon1, ele1, s1
      if (i1 == n) {
        lat1 = lat[n - 1]; lon1 = lon[n - 1]; ele1 = ele[n - 1]
        s1   = this.s[n - 1]
      } else {
        const d = (t1 - ts[i1 - 1]) / (ts[i1] - ts[i1 - 1])
        ;[lat1, lon1, ele1] = interpolateLL(
          lat[i1 - 1], lon[i1 - 1], ele[i1 - 1],
          lat[i1],     lon[i1],     ele[i1], d)
        s1 = (1 - d) * this.s[i1 - 1] + d * this.s[i1]
      }

      const ds  = s1 - s0
      const ds2 = s1 * s1 - s0 * s0
      const dz  = ele1 - ele0
      const dp  = greatCircleDistance(lat0, lon0, lat1, lon1)

      let progress
      if (ds == 0)         progress = 0
      else if (ds < dp)    progress = 1
      else                 progress = dp / ds

      this.speed[i - 1]    = 3.6 * ds / dt
      this.climb[i - 1]    = dz / dt
      this.tec[i - 1]      = dz / dt + ds2 / (2 * 9.80665)
      this.progress[i - 1] = progress
    }
    this.bounds.speed = new Bounds(this.speed)
    this.bounds.climb = new Bounds(this.climb)
    this.bounds.tec   = new Bounds(this.tec)

    // Per-segment state classification.
    const state = new Uint8Array(n - 1)  // default 0 == UNKNOWN

    const glide = new Uint8Array(n - 1)
    for (let i = 0; i < n - 1; i++) glide[i] = 0.9 <= this.progress[i] ? 1 : 0
    for (const [a, b] of condense(runsWhere(glide), this.t, 60))
      for (let i = a; i < b; i++) state[i] = GLIDE

    const dive = new Uint8Array(n - 1)
    for (let i = 0; i < n - 1; i++)
      dive[i] = this.progress[i] < 0.9 && this.climb[i] < 1 ? 1 : 0
    for (const [a, b] of condense(runsWhere(dive), this.t, 30))
      if (ele[b] - ele[a] < -100)
        for (let i = a; i < b; i++) state[i] = DIVE

    const thermal = new Uint8Array(n - 1)
    for (let i = 0; i < n - 1; i++)
      thermal[i] = ((this.progress[i] < 0.9 && 0 < this.climb[i]) ||
                    (this.speed[i] < 10 && 0 < this.climb[i]) ||
                    (1 < this.climb[i])) ? 1 : 0
    for (const [a, b] of condense(runsWhere(thermal), this.t, 60))
      for (let i = a; i < b; i++) state[i] = THERMAL

    this.thermals = []
    this.glides   = []
    this.dives    = []
    for (const [a, b] of runs(state)) {
      const duration = ts[b] - ts[a]
      const dz = ele[b] - ele[a]
      const kind = state[a]
      if      (kind == THERMAL && 60  <= duration && 50 < dz) this.thermals.push([a, b])
      else if (kind == DIVE    && 30  <= duration && dz / duration < -2) this.dives.push([a, b])
      else if (kind == GLIDE   && 120 <= duration) this.glides.push([a, b])
    }
  }


  // 3D Douglas-Peucker over the track. Returns a Uint32Array of fix
  // indices kept by the simplification, always including 0 and n-1.
  // Coordinates projected to a local equirectangular meter frame so
  // epsilon is in meters; vertical (ele) included so pure thermal
  // climbs aren't collapsed.
  _decimate(epsilon) {
    const n = this.lat.length
    if (n < 3) {
      const out = new Uint32Array(n)
      for (let i = 0; i < n; i++) out[i] = i
      return out
    }
    const R = 6371008.7714
    const lat0 = this.lat[0], lon0 = this.lon[0]
    const cosLat0 = Math.cos(lat0)
    const xs = new Float64Array(n)
    const ys = new Float64Array(n)
    const zs = new Float64Array(n)
    for (let i = 0; i < n; i++) {
      xs[i] = (this.lon[i] - lon0) * cosLat0 * R
      ys[i] = (this.lat[i] - lat0) * R
      zs[i] = this.ele[i]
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
    let count = 0
    for (let i = 0; i < n; i++) if (keep[i]) count++
    const out = new Uint32Array(count)
    let k = 0
    for (let i = 0; i < n; i++) if (keep[i]) out[k++] = i
    return out
  }


  // Serialize this Track to a structured-cloneable plain object. Used to
  // shuttle a fully-analyzed track from a worker back to the main thread.
  // Typed arrays survive structured clone, so we just hand them through.
  toPlain() {
    return {
      lat: this.lat, lon: this.lon, ele: this.ele, t: this.t,
      dayOffset: this.dayOffset,
      filename: this.filename, pilotName: this.pilotName,
      gliderType: this.gliderType, gliderId: this.gliderId,
      device: this.device, remark: this.remark, declaration: this.declaration,
      bounds: {
        ele:   this.bounds.ele.tuple(),
        time:  this.bounds.time.tuple(),
        t:     this.bounds.t.tuple(),
        speed: this.bounds.speed.tuple(),
        climb: this.bounds.climb.tuple(),
        tec:   this.bounds.tec.tuple(),
      },
      elevationData: this.elevationData,
      s: this.s,
      totalDzPositive: this.totalDzPositive,
      maxDzPositive:   this.maxDzPositive,
      speed: this.speed, climb: this.climb, tec: this.tec, progress: this.progress,
      thermals: this.thermals, glides: this.glides, dives: this.dives,
      renderIdx: this.renderIdx,
    }
  }


  // Inverse of toPlain. Restores a Track without re-running parse/analyse.
  static fromPlain(p) {
    const track = Object.create(Track.prototype)
    track.lat = p.lat
    track.lon = p.lon
    track.ele = p.ele
    track.t   = p.t
    track.dayOffset      = p.dayOffset
    track.filename       = p.filename
    track.pilotName      = p.pilotName
    track.gliderType     = p.gliderType
    track.gliderId       = p.gliderId
    track.device         = p.device
    track.remark         = p.remark
    track.elevationData  = p.elevationData
    track.s              = p.s
    track.totalDzPositive = p.totalDzPositive
    track.maxDzPositive   = p.maxDzPositive
    track.speed    = p.speed
    track.climb    = p.climb
    track.tec      = p.tec
    track.progress = p.progress
    track.thermals = p.thermals
    track.glides   = p.glides
    track.dives    = p.dives
    track.renderIdx = p.renderIdx
    if (p.declaration) {
      track.declaration = {
        name: p.declaration.name,
        tps:  p.declaration.tps.map(tp => ({
          name:   tp.name,
          coord:  new Coord(tp.coord.lat, tp.coord.lon, tp.coord.ele, tp.coord.dt),
          radius: tp.radius,
        })),
      }
    }
    else track.declaration = null
    const reb = ([min, max]) => Object.assign(Object.create(Bounds.prototype),
                                              {min, max})
    track.bounds = {
      ele:   reb(p.bounds.ele),
      time:  reb(p.bounds.time),
      t:     reb(p.bounds.t),
      speed: reb(p.bounds.speed),
      climb: reb(p.bounds.climb),
      tec:   reb(p.bounds.tec),
    }
    return track
  }
}


// Returns a Douglas-Peucker simplified [(t, altitude), ...] list for the
// given track. t is unix seconds, altitude in meters. epsilon is in meters
// of perpendicular deviation.
export const simplifiedAltitudeProfile = (track, epsilon = 1, maxPoints = Infinity) => {
  const indexes = incrDouglasPeucker(
    track.t, Array.from(track.ele), epsilon, maxPoints)
  return indexes.map(i => [track.t[i], track.ele[i]])
}
