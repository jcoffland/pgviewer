import {describe, it, expect} from 'vitest'
import {ThermalModel} from '../src/thermals/thermalModel.js'
import {NaiveModel}   from '../src/thermals/naive.js'


const D2R = Math.PI / 180


// Minimal track stub for base-helper tests. computeAirSteps needs
// lat/lon/t arrays; trimToWind needs windX; computeNettoRate needs
// climb.
const stubTrack = ({n = 6, sinkConst = 1.5} = {}) => {
  const lat   = new Float64Array(n).fill(45 * D2R)
  const lon   = new Float64Array(n)
  const t     = new Float64Array(n)
  const ele   = new Float32Array(n).fill(1000)
  const climb = new Float32Array(n)
  const windX = new Float32Array(n)
  const windY = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    lon[i] = (10 + i * 1e-4) * D2R          // step east ~7.86 m/s
    t[i]   = i
    climb[i] = 1.0
    windX[i] = 0
    windY[i] = 0
  }
  return {lat, lon, ele, t, climb, windX, windY}
}


describe('ThermalModel constructor', () => {
  it('captures track, n, cosLat0', () => {
    const tr = stubTrack({n: 5})
    const m = new NaiveModel(tr)
    expect(m.track).toBe(tr)
    expect(m.n).toBe(5)
    expect(Math.abs(m.cosLat0 - Math.cos(45 * D2R))).toBeLessThan(1e-9)
  })

  it('safe defaults on empty track', () => {
    const m = new NaiveModel({lat: new Float64Array(0)})
    expect(m.n).toBe(0)
    expect(m.cosLat0).toBe(1)
  })
})


describe('ThermalModel.trimToWind', () => {
  const make = wxValues => {
    const tr = stubTrack({n: wxValues.length})
    for (let i = 0; i < wxValues.length; i++) tr.windX[i] = wxValues[i]
    return new NaiveModel(tr)
  }

  it('full-finite segment unchanged', () => {
    const m = make([1, 1, 1, 1, 1])
    expect(m.trimToWind(0, 4)).toEqual([0, 4])
  })

  it('trims leading and trailing NaN', () => {
    const m = make([NaN, NaN, 1, 1, NaN])
    expect(m.trimToWind(0, 4)).toEqual([2, 3])
  })

  it('preserves mid-segment NaN gap', () => {
    const m = make([1, NaN, NaN, 1, 1])
    expect(m.trimToWind(0, 4)).toEqual([0, 4])
  })

  it('returns [null, null] for all-NaN range', () => {
    const m = make([NaN, NaN, NaN])
    expect(m.trimToWind(0, 2)).toEqual([null, null])
  })
})


describe('ThermalModel.computeNettoRate', () => {
  it('adds SINK_CONST to finite climb', () => {
    const tr = stubTrack({n: 4})
    tr.climb[0] = 1.0; tr.climb[1] = 2.0; tr.climb[2] = -0.5; tr.climb[3] = 0
    const m = new NaiveModel(tr)
    const out = m.computeNettoRate(0, 3)
    expect(out.length).toBe(4)
    expect(out[0]).toBe(1.0 + 1.5)
    expect(out[1]).toBe(2.0 + 1.5)
    expect(out[2]).toBe(-0.5 + 1.5)
    expect(out[3]).toBe(0   + 1.5)
  })

  it('non-finite climb → 0 (no NaN propagation)', () => {
    const tr = stubTrack({n: 3})
    tr.climb[1] = NaN
    const m = new NaiveModel(tr)
    const out = m.computeNettoRate(0, 2)
    expect(out[1]).toBe(0)
  })

  it('respects subclass SINK_CONST override', () => {
    class CustomModel extends ThermalModel {
      static SINK_CONST = 3.0
      estimate() {}
    }
    const tr = stubTrack({n: 1})
    tr.climb[0] = 1.0
    const m = new CustomModel(tr)
    expect(m.computeNettoRate(0, 0)[0]).toBe(4.0)
  })
})


describe('ThermalModel.computeAirSteps', () => {
  it('zero wind: stepX/stepY equal ground delta', () => {
    const tr = stubTrack({n: 4})
    const m = new NaiveModel(tr)
    const stepX = new Float64Array(3), stepY = new Float64Array(3)
    m.computeAirSteps(0, 3, stepX, stepY)
    // 1e-4 deg/sec * R_EARTH * cosLat at lat=45 ≈ 7.86 m east, 0 m north
    for (let k = 0; k < 3; k++) {
      expect(Math.abs(stepX[k] - 7.86)).toBeLessThan(0.05)
      expect(Math.abs(stepY[k])).toBeLessThan(1e-6)
    }
  })

  it('constant wind cancels exactly when wind == ground motion', () => {
    const tr = stubTrack({n: 4})
    // Set wind to match the eastward ground motion (~7.86 m/s).
    for (let i = 0; i < 4; i++) tr.windX[i] = 7.86
    const m = new NaiveModel(tr)
    const stepX = new Float64Array(3), stepY = new Float64Array(3)
    m.computeAirSteps(0, 3, stepX, stepY)
    // Air-frame motion ≈ 0 (the pilot is hovering relative to the air).
    for (let k = 0; k < 3; k++) expect(Math.abs(stepX[k])).toBeLessThan(0.01)
  })

  it('NaN wind in segment interior is linearly interpolated', () => {
    const tr = stubTrack({n: 5})
    for (let i = 0; i < 5; i++) tr.windX[i] = 0
    tr.windX[0] = 0
    tr.windX[4] = 4               // linear ramp endpoints 0..4
    tr.windX[1] = NaN
    tr.windX[2] = NaN
    tr.windX[3] = NaN
    const m = new NaiveModel(tr)
    const stepX = new Float64Array(4), stepY = new Float64Array(4)
    m.computeAirSteps(0, 4, stepX, stepY)
    // At the segment endpoints the wind subtraction differs by exactly 4 m
    // (=4 m/s * 1 s) — implied interpolation worked.
    expect(stepX[0]).toBeGreaterThan(stepX[3])
  })
})
