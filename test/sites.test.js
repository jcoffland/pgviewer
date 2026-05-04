import {describe, it, expect} from 'vitest'
import {findNearestTakeoff} from '../src/igc/sites/index.js'


const D2R = Math.PI / 180
const deg = (lat, lon) => findNearestTakeoff(lat * D2R, lon * D2R)


describe('findNearestTakeoff', () => {
  it('exact match returns zero distance', () => {
    // Ager 1 in the dataset: 42.04613, 0.74614, ES
    const r = deg(42.04613, 0.74614)
    expect(r).not.toBeNull()
    expect(r.iso).toBe('ES')
    expect(r.country).toBe('Spain')
    expect(r.name).toBe('Ager 1')
    expect(r.distanceM).toBeLessThan(10)
  })

  it('within 5km picks the nearest of multiple candidates', () => {
    // Slightly south-east of Ager 1 toward Ager 2 (42.03559, 0.73604).
    const r = deg(42.03700, 0.73800)
    expect(r).not.toBeNull()
    expect(r.name).toBe('Ager 2')
    expect(r.distanceM).toBeLessThan(500)
  })

  it('mid-Atlantic returns null', () => {
    expect(deg(30, -40)).toBeNull()
  })

  it('returns null when nearest is more than 5km away', () => {
    // 0.1 degree (~11 km) west of Ager
    const r = deg(42.04613, 0.60000)
    expect(r).toBeNull()
  })

  it('country full name is resolved', () => {
    // 360 Camp in India: 31.97343, 76.86736
    const r = deg(31.97343, 76.86736)
    expect(r).not.toBeNull()
    expect(r.iso).toBe('IN')
    expect(r.country).toBe('India')
  })
})
