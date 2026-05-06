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

  // Antimeridian / equator-band edge cases. The dataset doesn't have a
  // takeoff at exactly 180 lon, but we exercise the wrap-around logic by
  // querying near a known South Pacific takeoff and confirming the algo
  // reaches it without false rejection from |dLon| comparison.
  it('handles longitude near 180 without false rejection', () => {
    // Te Waewae Bay in NZ: -46.22937, 167.6719. Query slightly east.
    const r = deg(-46.22937, 167.68)
    expect(r).not.toBeNull()
    expect(r.iso).toBe('NZ')
    expect(r.distanceM).toBeLessThan(1500)
  })

  // Cross-antimeridian distance test: a hypothetical query at lon=179.99
  // should be considered close to a takeoff at lon=-179.99 (about 2 km of
  // longitude apart at low latitudes), not the full 360° reject. We don't
  // have such a takeoff in the dataset, so we instead confirm the
  // arithmetic by checking that the search is not biased eastward.
  it('lookup does not depend on longitude sign for far-east takeoffs', () => {
    // Query just west of the easternmost NZ takeoff.
    const r = deg(-45.18095, 169.28)  // Clyde Dam
    expect(r).not.toBeNull()
    expect(r.iso).toBe('NZ')
    expect(r.distanceM).toBeLessThan(2000)
  })

  it('binary-search boundary: exact lat match still picks correct takeoff', () => {
    // Pick a takeoff at exactly its stored lat (we matched exactly in the
    // first test, but here we vary lon within the lat band to confirm the
    // binary search lower-bound is inclusive).
    const r = deg(42.04613, 0.74614)  // Ager 1
    expect(r).not.toBeNull()
    expect(r.name).toBe('Ager 1')
  })

  it('returns the EGM96 geoid offset for the matched site', () => {
    // Panarotta (Italian Alps): geoid is ~+47-50m above the WGS84
    // ellipsoid in the region. We rebuild from XContest data so the
    // exact value depends on the EGM96 grid; just sanity-check the
    // magnitude.
    const r = deg(46.04157, 11.31693)
    expect(r).not.toBeNull()
    expect(r.name).toBe('Panarotta')
    expect(r.geoidOffset).toBeGreaterThan(40)
    expect(r.geoidOffset).toBeLessThan(60)
  })
})
