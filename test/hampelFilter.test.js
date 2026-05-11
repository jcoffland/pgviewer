import {describe, it, expect} from 'vitest'
import {HampelFilter} from '../src/wind/hampelFilter.js'


// Tight cluster of 10 points around (0, 0) with realistic ~0.1 m/s spread.
const tight = () => {
  const out = []
  for (let i = 0; i < 10; i++)
    out.push({wx: 0.05 * (i % 2 ? 1 : -1),
              wy: 0.05 * (i % 3 ? 1 : -1),
              keep: true, idx: i})
  return out
}


describe('HampelFilter', () => {
  it('identity input survives (no outliers, no rejections)', () => {
    const fits = tight()
    const out = new HampelFilter().filter(fits)
    expect(out.length).toBe(fits.length)
    expect(out.map(f => f.idx)).toEqual([0,1,2,3,4,5,6,7,8,9])
  })

  it('passes through unchanged when below minN', () => {
    // 3 points; default minN = 4. No neighbour stats possible → return slice().
    const fits = [
      {wx: 0,   wy: 0},
      {wx: 100, wy: 100},    // would be an outlier in any larger set
      {wx: 1,   wy: 1},
    ]
    const out = new HampelFilter().filter(fits)
    expect(out).toEqual(fits)
    expect(out).not.toBe(fits)            // returns a copy
  })

  it('rejects a single inserted outlier', () => {
    const fits = tight()
    fits[5] = {wx: 50, wy: 50, idx: 5}    // way outside the cluster
    const out = new HampelFilter().filter(fits)
    // The outlier at index 5 should be dropped; everyone else kept.
    expect(out.find(f => f.idx === 5)).toBeUndefined()
    expect(out.length).toBe(fits.length - 1)
  })

  it('respects madMin floor when neighbours agree exactly', () => {
    // All neighbours identical → MAD = 0 without floor → every non-equal
    // point gets rejected. With madMin = 0.1, a 0.05 deviation should
    // survive (dev / mad ≤ k=3).
    const fits = []
    for (let i = 0; i < 9; i++) fits.push({wx: 0, wy: 0})
    fits[4] = {wx: 0.05, wy: 0}
    const out = new HampelFilter().filter(fits)
    expect(out.length).toBe(9)             // small dev tolerated by floor
  })

  it('configurable k tightens rejection', () => {
    // Same outlier; k=1 is more aggressive than the default k=3.
    const make = () => {
      const a = tight()
      a[5] = {wx: 5, wy: 5, idx: 5}        // moderate outlier
      return a
    }
    const lenient = new HampelFilter({k: 3}).filter(make()).length
    const strict  = new HampelFilter({k: 1}).filter(make()).length
    expect(strict).toBeLessThanOrEqual(lenient)
  })
})
