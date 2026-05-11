import {describe, it, expect} from 'vitest'
import {extractRoute} from '../src/score/score.js'


// Synthesize a solver-shaped result. The solver returns Point objects
// with .x (lon deg), .y (lat deg), .r (fix index). extractRoute resolves
// elevation by indexing into `fixes` at .r.
const pt = (lon, lat, r) => ({x: lon, y: lat, r})


describe('extractRoute', () => {
  it('returns null when scoreInfo has no legs', () => {
    expect(extractRoute({scoreInfo: {}}, [])).toBeNull()
    expect(extractRoute({scoreInfo: {legs: []}}, [])).toBeNull()
  })

  it('returns null when scoreInfo is absent', () => {
    expect(extractRoute({}, [])).toBeNull()
  })

  it('extracts legs with lon/lat/ele', () => {
    const fixes = [
      {gpsAltitude: 1000}, {gpsAltitude: 1500},
      {gpsAltitude: 1800}, {gpsAltitude: 1200},
    ]
    const result = {
      scoreInfo: {
        legs: [
          {start: pt(10.0, 45.0, 0), finish: pt(10.5, 45.5, 1)},
          {start: pt(10.5, 45.5, 1), finish: pt(11.0, 46.0, 2)},
        ],
      },
    }
    const r = extractRoute(result, fixes)
    expect(r.legs).toHaveLength(2)
    expect(r.legs[0].a).toEqual({lon: 10.0, lat: 45.0, ele: 1000})
    expect(r.legs[0].b).toEqual({lon: 10.5, lat: 45.5, ele: 1500})
    expect(r.legs[1].b).toEqual({lon: 11.0, lat: 46.0, ele: 1800})
  })

  it('falls back to pressureAltitude when gpsAltitude missing', () => {
    const fixes = [{pressureAltitude: 800}, {pressureAltitude: 1100}]
    const result = {
      scoreInfo: {legs: [{start: pt(10, 45, 0), finish: pt(11, 46, 1)}]},
    }
    const r = extractRoute(result, fixes)
    expect(r.legs[0].a.ele).toBe(800)
    expect(r.legs[0].b.ele).toBe(1100)
  })

  it('extracts tps when present', () => {
    const fixes = [{gpsAltitude: 1000}, {gpsAltitude: 1500}, {gpsAltitude: 1800}]
    const result = {
      scoreInfo: {
        legs: [{start: pt(10, 45, 0), finish: pt(11, 46, 2)}],
        tp:   [pt(10.5, 45.5, 1)],
      },
    }
    const r = extractRoute(result, fixes)
    expect(r.tps).toHaveLength(1)
    expect(r.tps[0]).toEqual({lon: 10.5, lat: 45.5, ele: 1500})
  })

  it('tps defaults to empty array when scoreInfo.tp is missing', () => {
    const fixes = [{gpsAltitude: 1000}, {gpsAltitude: 1500}]
    const result = {
      scoreInfo: {legs: [{start: pt(10, 45, 0), finish: pt(11, 46, 1)}]},
    }
    const r = extractRoute(result, fixes)
    expect(r.tps).toEqual([])
  })

  it('defaults ele to 0 when fix is missing or has no altitude', () => {
    const fixes = [
      undefined,
      {},
      {gpsAltitude: 0},  // explicit zero — not a missing-fix sentinel
    ]
    const result = {
      scoreInfo: {legs: [
        {start: pt(10, 45, 0), finish: pt(10.5, 45.5, 1)},
        {start: pt(10.5, 45.5, 1), finish: pt(11, 46, 2)},
      ]},
    }
    const r = extractRoute(result, fixes)
    expect(r.legs[0].a.ele).toBe(0)
    expect(r.legs[0].b.ele).toBe(0)
    expect(r.legs[1].b.ele).toBe(0)
  })

  it('coerces solver string-numbers to numbers', () => {
    // Some solver builds emit string-typed coordinates; +x ensures we coerce.
    const fixes = [{gpsAltitude: 1000}, {gpsAltitude: 1500}]
    const result = {
      scoreInfo: {legs: [{
        start: {x: '10.5', y: '45.5', r: 0},
        finish: {x: '11.5', y: '46.5', r: 1},
      }]},
    }
    const r = extractRoute(result, fixes)
    expect(r.legs[0].a.lon).toBe(10.5)
    expect(r.legs[0].a.lat).toBe(45.5)
    expect(typeof r.legs[0].a.lon).toBe('number')
  })
})
