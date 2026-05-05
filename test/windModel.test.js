import {describe, it, expect} from 'vitest'
import {Track} from '../src/igc/track.js'
import {estimateWind} from '../src/igc/windModel.js'

const R_EARTH = 6371000


// Build a Track-like object directly populated with synthetic fix data
// expressed in local (dx, dy) meters around (lat0, lon0). Bypasses
// _filter / _analyse: we only need the fields estimateWind reads
// (lat, lon, t).
const fakeTrack = ({lat0, lon0, fixes}) => {
  const n = fixes.length
  const t = Object.create(Track.prototype)
  t.lat = new Float64Array(n)
  t.lon = new Float64Array(n)
  t.ele = new Float32Array(n)
  t.t   = new Float64Array(n)
  const cosLat = Math.cos(lat0)
  for (let i = 0; i < n; i++) {
    t.lon[i] = lon0 + fixes[i].dx / (R_EARTH * cosLat)
    t.lat[i] = lat0 + fixes[i].dy / R_EARTH
    t.ele[i] = fixes[i].ele
    t.t[i]   = fixes[i].t
  }
  t.thermals = []
  t.glides   = []
  t.dives    = []
  return t
}


// Synthetic flight: pilot with constant airspeed `airSpeed` flying at
// turn rate `omega` rad/s, heading starting at `heading0`. Wind is
// added uniformly. Output: fixes array plus the truth.
const syntheticCircle = ({
  n, airSpeed, omega, wind, heading0 = 0, dt = 1, ele0 = 1000,
}) => {
  const fixes = []
  let x = 0, y = 0
  let h = heading0
  for (let i = 0; i < n; i++) {
    fixes.push({dx: x, dy: y, ele: ele0, t: i * dt})
    // Move one step at airspeed in heading direction, plus wind drift.
    const ax = airSpeed * Math.cos(h)
    const ay = airSpeed * Math.sin(h)
    x += (ax + wind.x) * dt
    y += (ay + wind.y) * dt
    h += omega * dt
  }
  return fixes
}


describe('estimateWind', () => {
  it('attaches three Float32Array fields of length n', () => {
    const lat0 = 45 * Math.PI / 180
    const lon0 = 10 * Math.PI / 180
    const fixes = syntheticCircle({
      n: 100, airSpeed: 10, omega: 2 * Math.PI / 16,
      wind: {x: 3, y: 0},
    })
    const track = fakeTrack({lat0, lon0, fixes})
    estimateWind(track)
    expect(track.windX).toBeInstanceOf(Float32Array)
    expect(track.windY).toBeInstanceOf(Float32Array)
    expect(track.windVar).toBeInstanceOf(Float32Array)
    expect(track.windX.length).toBe(100)
  })

  it('recovers wind from clean circling synthetic to within 0.5 m/s', () => {
    const lat0 = 45 * Math.PI / 180
    const lon0 = 10 * Math.PI / 180
    // 100 fixes, 16-s circle period, 10 m/s airspeed, 3 m/s east wind.
    const wind = {x: 3, y: 0}
    const fixes = syntheticCircle({
      n: 100, airSpeed: 10, omega: 2 * Math.PI / 16, wind,
    })
    const track = fakeTrack({lat0, lon0, fixes})
    estimateWind(track)

    // Median of finite per-fix estimates.
    const xs = []
    const ys = []
    for (let i = 0; i < track.windX.length; i++) {
      if (Number.isFinite(track.windX[i])) {
        xs.push(track.windX[i])
        ys.push(track.windY[i])
      }
    }
    expect(xs.length).toBeGreaterThan(20)
    xs.sort((p, q) => p - q)
    ys.sort((p, q) => p - q)
    const mx = xs[xs.length >> 1]
    const my = ys[ys.length >> 1]
    expect(Math.abs(mx - wind.x)).toBeLessThan(0.5)
    expect(Math.abs(my - wind.y)).toBeLessThan(0.5)
  })

  it('returns NaN for straight-line flight (rejects via heading change)', () => {
    const lat0 = 45 * Math.PI / 180
    const lon0 = 10 * Math.PI / 180
    // Straight east, no turning.
    const fixes = syntheticCircle({
      n: 100, airSpeed: 10, omega: 0, wind: {x: 0, y: 0},
    })
    const track = fakeTrack({lat0, lon0, fixes})
    estimateWind(track)
    let any = false
    for (let i = 0; i < track.windX.length; i++)
      if (Number.isFinite(track.windX[i])) any = true
    expect(any).toBe(false)
  })

  it('NaN at edges (window doesn\'t fit), values in interior', () => {
    const lat0 = 45 * Math.PI / 180
    const lon0 = 10 * Math.PI / 180
    const fixes = syntheticCircle({
      n: 100, airSpeed: 10, omega: 2 * Math.PI / 16,
      wind: {x: 0, y: 2},
    })
    const track = fakeTrack({lat0, lon0, fixes})
    estimateWind(track)
    // First 15 and last 15 fixes have a half-window of 15 either side
    // truncated -> always NaN.
    for (let i = 0; i < 15; i++)
      expect(Number.isNaN(track.windX[i])).toBe(true)
    for (let i = 100 - 15; i < 100; i++)
      expect(Number.isNaN(track.windX[i])).toBe(true)
    // Mid-track should be finite.
    expect(Number.isFinite(track.windX[50])).toBe(true)
  })

  it('windVar is small for clean signal, larger for noisy signal', () => {
    const lat0 = 45 * Math.PI / 180
    const lon0 = 10 * Math.PI / 180
    const wind = {x: 4, y: 1}

    const cleanFixes = syntheticCircle({
      n: 100, airSpeed: 10, omega: 2 * Math.PI / 16, wind,
    })
    const cleanTrack = fakeTrack({lat0, lon0, fixes: cleanFixes})
    estimateWind(cleanTrack)

    // Add deterministic per-fix airspeed noise: airspeed varies by
    // ~1 m/s sinusoidally with phase that doesn't align with heading.
    const noisyFixes = []
    let x = 0, y = 0
    let h = 0
    const omega = 2 * Math.PI / 16
    for (let i = 0; i < 100; i++) {
      noisyFixes.push({dx: x, dy: y, ele: 1000, t: i})
      const noise = 1.0 * Math.sin(0.31 * i)
      const aSpeed = 10 + noise
      x += aSpeed * Math.cos(h) + wind.x
      y += aSpeed * Math.sin(h) + wind.y
      h += omega
    }
    const noisyTrack = fakeTrack({lat0, lon0, fixes: noisyFixes})
    estimateWind(noisyTrack)

    const meanFinite = arr => {
      let s = 0, n = 0
      for (const v of arr) if (Number.isFinite(v)) {s += v; n++}
      return n ? s / n : NaN
    }
    const cleanV = meanFinite(cleanTrack.windVar)
    const noisyV = meanFinite(noisyTrack.windVar)
    expect(cleanV).toBeLessThan(0.1)
    expect(cleanV).toBeLessThan(noisyV)
  })

  it('two flights in the same wind agree (consistency check)', () => {
    const lat0 = 45 * Math.PI / 180
    const lon0 = 10 * Math.PI / 180
    const wind = {x: 2.5, y: -1.5}

    const f1 = syntheticCircle({
      n: 80, airSpeed: 10, omega: 2 * Math.PI / 16, wind, heading0: 0,
    })
    const f2 = syntheticCircle({
      n: 80, airSpeed: 11, omega: -2 * Math.PI / 18, wind, heading0: 1.7,
    })
    const t1 = fakeTrack({lat0, lon0, fixes: f1})
    const t2 = fakeTrack({lat0, lon0, fixes: f2})
    estimateWind(t1)
    estimateWind(t2)

    const med = arr => {
      const xs = []
      for (const v of arr) if (Number.isFinite(v)) xs.push(v)
      xs.sort((a, b) => a - b)
      return xs[xs.length >> 1]
    }
    const w1x = med(t1.windX), w1y = med(t1.windY)
    const w2x = med(t2.windX), w2y = med(t2.windY)
    expect(Math.abs(w1x - w2x)).toBeLessThan(0.5)
    expect(Math.abs(w1y - w2y)).toBeLessThan(0.5)
    // And both close to truth.
    expect(Math.abs(w1x - wind.x)).toBeLessThan(0.5)
    expect(Math.abs(w1y - wind.y)).toBeLessThan(0.5)
  })
})
