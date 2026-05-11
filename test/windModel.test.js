import {describe, it, expect} from 'vitest'
import {WindModel}     from '../src/wind/windModel.js'
import {CosfitModel}   from '../src/wind/cosfit.js'
import {VfitModel}     from '../src/wind/vfit.js'


const D2R     = Math.PI / 180
const R_EARTH = 6371000


// Build a synthetic Track-like object: pilot circles in still or moving
// air around `(0, 0)`. Air-frame motion is a circle of radius `radius`
// at airspeed `airspeed` (m/s); ground motion adds constant wind
// `(wx, wy)`.
const syntheticCircling = ({
  nFixes  = 200,
  airspeed = 10,
  radius   = 50,
  wx       = 0,
  wy       = 0,
  lat0Deg  = 45,
  lon0Deg  = 10,
  ele      = 1500,
}) => {
  const lat0    = lat0Deg * D2R
  const lon0    = lon0Deg * D2R
  const cosLat0 = Math.cos(lat0)
  const omega   = airspeed / radius          // rad/s, true angular rate
  const dt      = 1                          // 1 Hz fix rate

  const lat   = new Float64Array(nFixes)
  const lon   = new Float64Array(nFixes)
  const eleA  = new Float32Array(nFixes)
  const t     = new Float64Array(nFixes)
  const climb = new Float32Array(nFixes)

  for (let i = 0; i < nFixes; i++) {
    const ti = i * dt
    // Air-frame position on a circle, plus integrated wind drift.
    const xAir = radius * Math.cos(omega * ti)
    const yAir = radius * Math.sin(omega * ti)
    const x = xAir + wx * ti                 // east, m
    const y = yAir + wy * ti                 // north, m
    lat[i] = lat0 + y / R_EARTH
    lon[i] = lon0 + x / (R_EARTH * cosLat0)
    eleA[i] = ele + ti                       // gentle 1 m/s climb
    t[i]    = ti
    climb[i] = 1.0
  }
  // Mark the entire flight as one thermal segment.
  return {lat, lon, ele: eleA, t, climb, thermals: [[0, nFixes - 1]]}
}


describe('WindModel base — computeGroundVelocity', () => {
  it('eastward constant motion → heading ≈ π/2, gx > 0, gy ≈ 0', () => {
    const cosLat0 = Math.cos(45 * D2R)
    // 7.86 m/s east at lat=45° → ~1e-4 deg-lon/sec
    const lat = new Float64Array(5)
    const lon = new Float64Array(5)
    const t   = new Float64Array(5)
    for (let i = 0; i < 5; i++) {
      lat[i] = 45 * D2R
      lon[i] = (10 + i * 1e-4) * D2R
      t[i]   = i
    }
    const track = {lat, lon, t, ele: new Float32Array(5),
                   climb: new Float32Array(5), thermals: []}
    const wm = new CosfitModel(track)
    const gx = new Float64Array(5), gy = new Float64Array(5), hd = new Float64Array(5)
    wm.computeGroundVelocity(gx, gy, hd)
    // Interior fixes (skip edge replication): gx ≈ +7.86, gy ≈ 0, hd ≈ π/2.
    expect(gx[2]).toBeGreaterThan(7)
    expect(gx[2]).toBeLessThan(9)
    expect(Math.abs(gy[2])).toBeLessThan(0.01)
    expect(Math.abs(hd[2] - Math.PI / 2)).toBeLessThan(0.01)
  })
})


describe('WindModel base — quality()', () => {
  // Use the default thresholds [0.4, 0.6, 0.8, 1.0, 1.4].
  const fakeTrack = {lat: new Float64Array(2), lon: new Float64Array(2),
                     ele: new Float32Array(2), t: new Float64Array(2),
                     climb: new Float32Array(2), thermals: []}
  const wm = new CosfitModel(fakeTrack)

  it('maps circleQ to 5..0 by threshold band', () => {
    expect(wm.quality(0.0)).toBe(5)
    expect(wm.quality(0.5)).toBe(4)
    expect(wm.quality(0.7)).toBe(3)
    expect(wm.quality(0.9)).toBe(2)
    expect(wm.quality(1.2)).toBe(1)
    expect(wm.quality(2.0)).toBe(0)        // past last threshold
  })

  it('rms < 0.5 adds +1 (clamped at 5)', () => {
    expect(wm.quality(0.5, 0.1)).toBe(5)   // 4 + 1
    expect(wm.quality(0.0, 0.1)).toBe(5)   // already 5, clamped
  })

  it('rms > 2 subtracts 1 (clamped at 0)', () => {
    expect(wm.quality(0.5, 3)).toBe(3)     // 4 - 1
    expect(wm.quality(1.2, 3)).toBe(0)     // 1 - 1 = 0 (clamped)
  })
})


describe('WindModel.estimate — synthetic circling in known wind', () => {
  // Calm air: wind estimate should be near zero, airspeed near 10.
  it('recovers near-zero wind in calm air', () => {
    const track = syntheticCircling({nFixes: 240, airspeed: 10, radius: 50})
    const wm    = new CosfitModel(track)
    wm.estimate()

    // Look at an interior fix where the WindStore should have full coverage.
    const i = 120
    expect(Number.isFinite(track.windX[i])).toBe(true)
    expect(Math.hypot(track.windX[i], track.windY[i])).toBeLessThan(1.0)
    expect(Math.abs(track.airSpeed[i] - 10)).toBeLessThan(1.0)
  })

  it('recovers an applied northward wind', () => {
    const track = syntheticCircling({nFixes: 240, airspeed: 10, radius: 50,
                                     wx: 0, wy: 3})
    const wm = new CosfitModel(track)
    wm.estimate()

    const i = 120
    expect(Number.isFinite(track.windX[i])).toBe(true)
    expect(Math.abs(track.windX[i] - 0)).toBeLessThan(1.0)
    expect(Math.abs(track.windY[i] - 3)).toBeLessThan(1.0)
    expect(Math.abs(track.airSpeed[i] - 10)).toBeLessThan(1.5)
  })

  it('VfitModel also recovers wind on same synthetic input', () => {
    const track = syntheticCircling({nFixes: 240, airspeed: 10, radius: 50,
                                     wx: 2, wy: 0})
    const wm = new VfitModel(track)
    wm.estimate()
    const i = 120
    expect(Number.isFinite(track.windX[i])).toBe(true)
    expect(Math.abs(track.windX[i] - 2)).toBeLessThan(1.5)
    expect(Math.abs(track.windY[i] - 0)).toBeLessThan(1.5)
  })

  it('writes the four canonical wind fields', () => {
    const track = syntheticCircling({nFixes: 200})
    const wm = new CosfitModel(track)
    wm.estimate()
    expect(track.windX).toBeInstanceOf(Float32Array)
    expect(track.windY).toBeInstanceOf(Float32Array)
    expect(track.windVar).toBeInstanceOf(Float32Array)
    expect(track.airSpeed).toBeInstanceOf(Float32Array)
    expect(track.windX.length).toBe(200)
  })

  it('bails gracefully when no thermals', () => {
    const t = syntheticCircling({nFixes: 50})
    t.thermals = []
    const wm = new CosfitModel(t)
    wm.estimate()
    // All NaN — no usable measurements.
    for (let i = 0; i < t.windX.length; i++)
      expect(Number.isNaN(t.windX[i])).toBe(true)
  })
})


describe('WindModel.emptyFields / writeFields', () => {
  it('emptyFields returns 4 NaN-filled Float32Arrays of length n', () => {
    const f = WindModel.emptyFields(7)
    expect(f.windX.length).toBe(7)
    expect(f.windY.length).toBe(7)
    expect(f.windVar.length).toBe(7)
    expect(f.airSpeed.length).toBe(7)
    for (const k of ['windX', 'windY', 'windVar', 'airSpeed'])
      for (let i = 0; i < 7; i++) expect(Number.isNaN(f[k][i])).toBe(true)
  })

  it('writeFields aliases each field onto track', () => {
    const track = {}
    const f = WindModel.emptyFields(3)
    WindModel.writeFields(track, f)
    expect(track.windX).toBe(f.windX)
    expect(track.windY).toBe(f.windY)
    expect(track.windVar).toBe(f.windVar)
    expect(track.airSpeed).toBe(f.airSpeed)
  })
})
