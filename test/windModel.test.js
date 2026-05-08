import {describe, it, expect} from 'vitest'
import {Track} from '../src/igc/track.js'
import {estimateWind} from '../src/igc/windModel.js'

const R_EARTH = 6371000


// Build a Track-like object directly populated with synthetic fix data
// expressed in local (dx, dy) meters around (lat0, lon0). Bypasses
// _filter / _analyse: we only need the fields estimateWind reads.
//
// `thermalRange` is [a, b] of indices to mark as a thermal segment so
// the circle-wind estimator runs on it.
const fakeTrack = ({lat0, lon0, fixes, thermalRange}) => {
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
  t.thermals = thermalRange ? [thermalRange] : []
  t.glides   = []
  t.dives    = []
  return t
}


// Synthetic flight: pilot with constant airspeed `airSpeed` flying at
// turn rate `omega` rad/s, heading starting at `heading0`. Wind is
// added uniformly. Output: fixes array.
const syntheticCircle = ({
  n, airSpeed, omega, wind, heading0 = 0, dt = 1, ele0 = 1000,
}) => {
  const fixes = []
  let x = 0, y = 0
  let h = heading0
  for (let i = 0; i < n; i++) {
    fixes.push({dx: x, dy: y, ele: ele0, t: i * dt})
    const ax = airSpeed * Math.cos(h)
    const ay = airSpeed * Math.sin(h)
    x += (ax + wind.x) * dt
    y += (ay + wind.y) * dt
    h += omega * dt
  }
  return fixes
}


describe('estimateWind', () => {
  it('attaches four Float32Array fields of length n', () => {
    const lat0 = 45 * Math.PI / 180
    const lon0 = 10 * Math.PI / 180
    const fixes = syntheticCircle({
      n: 100, airSpeed: 10, omega: 2 * Math.PI / 16,
      wind: {x: 3, y: 0},
    })
    const track = fakeTrack({lat0, lon0, fixes, thermalRange: [0, 99]})
    estimateWind(track)
    expect(track.windX).toBeInstanceOf(Float32Array)
    expect(track.windY).toBeInstanceOf(Float32Array)
    expect(track.windVar).toBeInstanceOf(Float32Array)
    expect(track.airSpeed).toBeInstanceOf(Float32Array)
    expect(track.windX.length).toBe(100)
  })

  it('recovers wind from clean circling synthetic to within 0.5 m/s', () => {
    const lat0 = 45 * Math.PI / 180
    const lon0 = 10 * Math.PI / 180
    const wind = {x: 3, y: 0}
    const fixes = syntheticCircle({
      n: 100, airSpeed: 10, omega: 2 * Math.PI / 16, wind,
    })
    const track = fakeTrack({lat0, lon0, fixes, thermalRange: [0, 99]})
    estimateWind(track)

    const xs = [], ys = []
    for (let i = 0; i < track.windX.length; i++) {
      if (Number.isFinite(track.windX[i])) {
        xs.push(track.windX[i]); ys.push(track.windY[i])
      }
    }
    expect(xs.length).toBeGreaterThan(20)
    xs.sort((p, q) => p - q); ys.sort((p, q) => p - q)
    const mx = xs[xs.length >> 1]
    const my = ys[ys.length >> 1]
    expect(Math.abs(mx - wind.x)).toBeLessThan(0.5)
    expect(Math.abs(my - wind.y)).toBeLessThan(0.5)
  })

  it('returns NaN when no thermal segments are detected', () => {
    const lat0 = 45 * Math.PI / 180
    const lon0 = 10 * Math.PI / 180
    const fixes = syntheticCircle({
      n: 100, airSpeed: 10, omega: 2 * Math.PI / 16,
      wind: {x: 3, y: 0},
    })
    const track = fakeTrack({lat0, lon0, fixes})
    estimateWind(track)
    let any = false
    for (let i = 0; i < track.windX.length; i++)
      if (Number.isFinite(track.windX[i])) any = true
    expect(any).toBe(false)
  })

  it('returns NaN for straight-line flight even inside a thermal segment', () => {
    const lat0 = 45 * Math.PI / 180
    const lon0 = 10 * Math.PI / 180
    const fixes = syntheticCircle({
      n: 100, airSpeed: 10, omega: 0, wind: {x: 0, y: 0},
    })
    const track = fakeTrack({lat0, lon0, fixes, thermalRange: [0, 99]})
    estimateWind(track)
    let any = false
    for (let i = 0; i < track.windX.length; i++)
      if (Number.isFinite(track.windX[i])) any = true
    expect(any).toBe(false)
  })

  it('produces wind values throughout a circling segment', () => {
    const lat0 = 45 * Math.PI / 180
    const lon0 = 10 * Math.PI / 180
    const fixes = syntheticCircle({
      n: 100, airSpeed: 10, omega: 2 * Math.PI / 16,
      wind: {x: 0, y: 2},
    })
    const track = fakeTrack({lat0, lon0, fixes, thermalRange: [0, 99]})
    estimateWind(track)
    let nFinite = 0
    for (let i = 0; i < 100; i++)
      if (Number.isFinite(track.windX[i])) nFinite++
    expect(nFinite).toBeGreaterThan(80)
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
    const t1 = fakeTrack({lat0, lon0, fixes: f1, thermalRange: [0, 79]})
    const t2 = fakeTrack({lat0, lon0, fixes: f2, thermalRange: [0, 79]})
    estimateWind(t1); estimateWind(t2)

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
    expect(Math.abs(w1x - wind.x)).toBeLessThan(0.5)
    expect(Math.abs(w1y - wind.y)).toBeLessThan(0.5)
  })
})
