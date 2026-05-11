import {describe, it, expect} from 'vitest'
import {WindStore} from '../src/wind/windStore.js'


const close = (a, b, eps = 0.05) => Math.abs(a - b) < eps


describe('WindStore', () => {
  it('reports found=false on empty store', () => {
    const s = new WindStore()
    const r = s.getWind(100, 1000)
    expect(r.found).toBe(false)
  })

  it('returns the only measurement when alone', () => {
    const s = new WindStore()
    s.add(100, 1000, 3, 4, 5)        // t=100s, alt=1000m, w=(3,4), q=5
    const r = s.getWind(100, 1000)
    expect(r.found).toBe(true)
    expect(close(r.wx, 3)).toBe(true)
    expect(close(r.wy, 4)).toBe(true)
  })

  it('weighted average lies between two known measurements', () => {
    const s = new WindStore()
    s.add(100, 1000, 0, 0, 5)
    s.add(200, 1000, 10, 0, 5)
    // Query at midpoint t=150 (same alt). Symmetric weighting → ~5 m/s.
    const r = s.getWind(150, 1000)
    expect(r.found).toBe(true)
    expect(r.wx).toBeGreaterThan(0)
    expect(r.wx).toBeLessThan(10)
    expect(close(r.wx, 5, 0.5)).toBe(true)
    expect(close(r.wy, 0)).toBe(true)
  })

  it('closer-in-time measurement dominates', () => {
    const s = new WindStore()
    s.add(100, 1000, 0, 0, 5)
    s.add(200, 1000, 10, 0, 5)
    const rNear100 = s.getWind(110, 1000)
    const rNear200 = s.getWind(190, 1000)
    expect(rNear100.wx).toBeLessThan(5)
    expect(rNear200.wx).toBeGreaterThan(5)
  })

  it('higher quality dominates same-position lower-quality', () => {
    const s = new WindStore()
    s.add(100, 1000, 0, 0, 5)        // good
    s.add(100, 1000, 10, 0, 1)       // poor
    const r = s.getWind(100, 1000)
    expect(r.found).toBe(true)
    // High-quality wx=0 dominates → result much closer to 0 than 5.
    expect(r.wx).toBeLessThan(3)
  })

  it('returns found=false outside TIME_RANGE (300 s)', () => {
    const s = new WindStore()
    s.add(0, 1000, 5, 5, 5)
    const r = s.getWind(1000, 1000)         // 1000 s away
    expect(r.found).toBe(false)
  })

  it('returns found=false outside ALT_RANGE (1000 m)', () => {
    const s = new WindStore()
    s.add(100, 0, 5, 5, 5)
    const r = s.getWind(100, 5000)
    expect(r.found).toBe(false)
  })

  it('altitude difference reduces influence', () => {
    const s = new WindStore()
    s.add(100, 1000, 0, 0, 5)        // exact alt match
    s.add(100, 1500, 10, 0, 5)       // 500 m up
    const r = s.getWind(100, 1000)
    expect(r.found).toBe(true)
    // Exact alt match heavily dominates the 500m-off measurement.
    expect(r.wx).toBeLessThan(2)
  })
})
