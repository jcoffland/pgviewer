import {describe, it, expect} from 'vitest'
import {decimateCoords} from '../src/analysis/pipeline.js'
import {Coord}          from '../src/analysis/coord.js'


// Build a Coord at given lat/lon (deg) and elevation. Time set to index seconds.
const D2R = Math.PI / 180
const mk = (lat, lon, ele, t = 0) => new Coord(lat * D2R, lon * D2R, ele, t)


describe('decimateCoords', () => {
  it('returns slice for empty input', () => {
    const out = decimateCoords([], 2)
    expect(out).toEqual([])
  })

  it('returns slice for 1-point input', () => {
    const c = [mk(45, 10, 1000)]
    const out = decimateCoords(c, 2)
    expect(out.length).toBe(1)
    expect(out[0]).toBe(c[0])
  })

  it('returns slice for 2-point input', () => {
    const c = [mk(45, 10, 1000, 0), mk(45.001, 10.001, 1010, 1)]
    const out = decimateCoords(c, 2)
    expect(out.length).toBe(2)
    expect(out[0]).toBe(c[0])
    expect(out[1]).toBe(c[1])
  })

  it('reduces a straight 3D line to its endpoints', () => {
    // 50 colinear points in lat / ele.
    const N = 50
    const c = []
    for (let i = 0; i < N; i++) {
      const t = i / (N - 1)
      // Linear: from (45.0, 10.0, 1000) to (45.05, 10.0, 1500)
      c.push(mk(45 + t * 0.05, 10, 1000 + t * 500, i))
    }
    const out = decimateCoords(c, 2)
    expect(out.length).toBe(2)
    expect(out[0]).toBe(c[0])
    expect(out[out.length - 1]).toBe(c[N - 1])
  })

  it('keeps a salient bend above epsilon', () => {
    // V-shape: 0..10 going down then up, peak deviation way above 2 m.
    // Using elevation as the salient axis (3D DP).
    const c = [
      mk(45, 10, 1000, 0),
      mk(45.0001, 10, 1000, 1),  // along straight line
      mk(45.0002, 10, 1500, 2),  // 500m peak — very salient
      mk(45.0003, 10, 1000, 3),
      mk(45.0004, 10, 1000, 4),
    ]
    const out = decimateCoords(c, 2)
    expect(out.length).toBeGreaterThanOrEqual(3)
    // Peak (index 2) must be kept.
    expect(out.some(x => x === c[2])).toBe(true)
  })

  it('preserves endpoints exactly', () => {
    const c = []
    for (let i = 0; i < 100; i++)
      c.push(mk(45 + Math.random() * 0.01, 10 + Math.random() * 0.01,
                1000 + Math.random() * 200, i))
    const out = decimateCoords(c, 5)
    expect(out[0]).toBe(c[0])
    expect(out[out.length - 1]).toBe(c[c.length - 1])
  })

  it('zero epsilon keeps every distinct point', () => {
    // Wiggle a track so adjacent points are NOT colinear in 3D — DP with
    // eps=0 should keep them all because any non-zero deviation > 0.
    const c = []
    for (let i = 0; i < 30; i++) {
      const lat = 45 + i * 0.0001
      // Perpendicular wiggle in elevation
      c.push(mk(lat, 10, 1000 + (i % 2) * 10, i))
    }
    const out = decimateCoords(c, 0)
    expect(out.length).toBe(30)
  })

  it('output indices are monotonic in source order', () => {
    const c = []
    for (let i = 0; i < 50; i++)
      c.push(mk(45 + i * 0.0002, 10 + Math.sin(i) * 0.001,
                1000 + Math.cos(i) * 50, i))
    const out = decimateCoords(c, 3)
    let lastT = -Infinity
    for (const o of out) {
      expect(o.dt).toBeGreaterThan(lastT)
      lastT = o.dt
    }
  })
})
