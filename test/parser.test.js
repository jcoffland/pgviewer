import {describe, it, expect} from 'vitest'
import {readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {dirname, join} from 'node:path'
import {analyzeIgc} from '../src/analysis/pipeline.js'


const __dirname = dirname(fileURLToPath(import.meta.url))
const fixture = name => readFileSync(join(__dirname, 'fixtures', name), 'utf8')


describe('analyzeIgc on synthetic minimal file', () => {
  const igc = [
    'AXXXSAMPLE',
    'HFDTE140709',
    'HFPLTPILOTINCHARGE:Test Pilot',
    'HFGTYGLIDERTYPE:TestWing',
    'HFGIDGLIDERID:T-001',
    'B1101355206343N00006198WA0058700558',
    'B1101455206400N00006300WA0060000570',
    'B1102005206500N00006400WA0070000670',
    'B1102155206600N00006500WA0080000770',
    'B1103005206700N00006600WA0070000670',
    'B1103305206800N00006700WA0060000570',
    'B1104005206900N00006800WA0050000470',
    'B1104305207000N00006900WA0040000370',
  ].join('\n')

  it('parses B records', () => {
    const t = analyzeIgc(igc, 'synth.igc')
    // Pipeline includes DP decimation; some fixes may be dropped.
    expect(t.t.length).toBeGreaterThan(0)
    expect(t.t.length).toBeLessThanOrEqual(8)
  })

  it('extracts header fields', () => {
    const t = analyzeIgc(igc, 'synth.igc')
    expect(t.pilotName).toBe('Test Pilot')
    expect(t.gliderType).toBe('TestWing')
    expect(t.gliderId).toBe('T-001')
  })

  it('produces altitude from pressure shifted by GPS offset', () => {
    const t = analyzeIgc(igc, 'synth.igc')
    // press[0] = 587, gps[0] = 558, diff = -29. Kalman-tracked offset
    // starts near the median diff (-30) and converges toward the local
    // observation. Result is close to 558 (gps) but anchored to pressure.
    expect(Math.abs(t.ele[0] - 558) < 2).toBe(true)
  })

  it('falls back to GPS when pressure is missing', () => {
    const noPress = [
      'AXXXTEST',
      'HFDTE140709',
      'B1101355206343N00006198WA0000000558',
      'B1101455206400N00006300WA0000000570',
    ].join('\n')
    const t = analyzeIgc(noPress)
    expect(t.ele[0]).toBeCloseTo(558, 0)
  })

  it('falls back to pressure when GPS is missing', () => {
    const noGps = [
      'AXXXTEST',
      'HFDTE140709',
      'B1101355206343N00006198WA0058700000',
      'B1101455206400N00006300WA0060000000',
    ].join('\n')
    const t = analyzeIgc(noGps)
    expect(t.ele[0]).toBeCloseTo(587, 0)
  })

  it('parses date from HFDTE', () => {
    const t = analyzeIgc(igc, 'synth.igc')
    const first = new Date(t.t[0] * 1000)
    expect(first.getUTCFullYear()).toBe(2009)
    expect(first.getUTCMonth()).toBe(6)  // July (0-indexed)
    expect(first.getUTCDate()).toBe(14)
  })

  it('parses lat/lon correctly', () => {
    const t = analyzeIgc(igc, 'synth.igc')
    // 5206343N → 52° 06.343' N → 52 + 6.343/60 ≈ 52.10572°
    // _filter Kalman smoother shifts each axis by sub-meter amounts —
    // ~1e-5 deg ≈ 1m, so 1e-4 (≈10m) is a comfortable tolerance.
    const close = (a, b, eps = 1e-4) => Math.abs(a - b) < eps
    expect(close(t.latDeg(0), 52.10572)).toBe(true)
    // 00006198W → 0° 06.198' W → -(0 + 6.198/60) ≈ -0.10330°
    expect(close(t.lonDeg(0), -0.10330)).toBe(true)
  })
})


describe('analyzeIgc on real fixture (sample.igc)', () => {
  const text = fixture('sample.igc')

  it('parses without throwing', () => {
    const t = analyzeIgc(text, 'sample.igc')
    expect(t.t.length).toBeGreaterThan(0)
  })

  it('produces a valid track', () => {
    const t = analyzeIgc(text, 'sample.igc')
    expect(new Date(t.t[0] * 1000) instanceof Date).toBe(true)
    expect(t.elevationData).toBe(true)
    expect(t.bounds.ele.max).toBeGreaterThan(0)
  })

  it('parses C records (declaration)', () => {
    const t = analyzeIgc(text, 'sample.igc')
    if (t.declaration) {
      expect(t.declaration.tps.length).toBeGreaterThan(0)
      expect(t.declaration.name).toBe('Declaration')
    }
  })
})


describe('analyzeIgc edge cases', () => {
  it('throws on file with no B records', () => {
    expect(() => analyzeIgc('AXXXTEST\nHFDTE140709\n', 'empty.igc'))
      .toThrow(/no B records/)
  })

  it('skips bad records and keeps going', () => {
    const igc = [
      'AXXXTEST',
      'HFDTE140709',
      'BBADRECORD',
      'B1101355206343N00006198WA0058700558',
      'B1101455206400N00006300WA0060000570',
    ].join('\n')
    const t = analyzeIgc(igc)
    expect(t.t.length).toBe(2)
  })

  it('rolls over date for descending timestamps', () => {
    // Two B records where second has earlier time-of-day → should roll over
    const igc = [
      'AXXXTEST',
      'HFDTE140709',
      'B2300005206343N00006198WA0058700558',
      'B0030005206400N00006300WA0060000570',
      'B0030305206500N00006400WA0060000570',
    ].join('\n')
    const t = analyzeIgc(igc)
    expect(t.t.length).toBe(3)
    const day0 = new Date(t.t[0] * 1000).getUTCDate()
    const day1 = new Date(t.t[1] * 1000).getUTCDate()
    expect(day1).toBe(day0 + 1)
  })
})
