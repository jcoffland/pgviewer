import {describe, it, expect} from 'vitest'
import {Coord} from '../src/analysis/coord.js'
import {Track, THERMAL, GLIDE} from '../src/analysis/track.js'


// Build a synthetic track of N points starting at (lat, lon, ele0), moving
// `lonStep` degrees east per sample, gaining `dEle` meters per sample,
// at `dtSec` seconds between samples. Defaults are paraglider-realistic
// (~7 m/s ground speed, no climb).
const synth = ({n = 30, lat = 45, lon = 10, ele0 = 1000,
                lonStep = 0.0001, dEle = 0, dtSec = 1, t0 = null} = {}) => {
  const start = t0 || new Date(Date.UTC(2024, 5, 15, 10, 0, 0))
  const out = []
  for (let i = 0; i < n; i++)
    out.push(Coord.deg(
      lat,
      lon + i * lonStep,
      ele0 + i * dEle,
      new Date(start.getTime() + i * dtSec * 1000)))
  return out
}


describe('Track filter', () => {
  it('drops out-of-order points', () => {
    const t0 = new Date(Date.UTC(2024, 0, 1, 10, 0, 0))
    const a = Coord.deg(45, 10,        1000, new Date(t0.getTime() + 0))
    const b = Coord.deg(45, 10.0001,   1000, new Date(t0.getTime() + 1000))
    // earlier than b — should be skipped
    const c = Coord.deg(45, 10.0002,   1000, new Date(t0.getTime() + 500))
    const d = Coord.deg(45, 10.0002,   1000, new Date(t0.getTime() + 2000))
    const track = new Track([a, b, c, d])
    expect(track.t.length).toBe(3)
  })

  it('drops points exceeding ground speed limit', () => {
    const t0 = new Date(Date.UTC(2024, 0, 1, 10, 0, 0))
    const coords = [
      Coord.deg(45, 10,        1000, new Date(t0.getTime() + 0)),
      Coord.deg(45, 10.0001,   1000, new Date(t0.getTime() + 1000)),
      // ~78 km east in 1 second: well over the 33 m/s limit, dropped
      Coord.deg(45, 11,        1000, new Date(t0.getTime() + 2000)),
      Coord.deg(45, 10.0002,   1000, new Date(t0.getTime() + 3000)),
    ]
    const track = new Track(coords)
    expect(track.t.length).toBe(3)
  })

  it('drops a gross spike in altitude after warmup', () => {
    // 30 seconds of steady level flight at 1000m, then one point that
    // jumps 200m up, then back to normal.
    const t0 = new Date(Date.UTC(2024, 0, 1, 10, 0, 0))
    const lonAt = m => 10 + m * (1 / 78000)
    const coords = []
    for (let i = 0; i < 30; i++)
      coords.push(Coord.deg(
        45, lonAt(7 * i), 1000, new Date(t0.getTime() + i * 1000)))
    // Spike
    coords.push(Coord.deg(
      45, lonAt(7 * 30), 1200, new Date(t0.getTime() + 30000)))
    // Recovery
    coords.push(Coord.deg(
      45, lonAt(7 * 31), 1000, new Date(t0.getTime() + 31000)))
    const track = new Track(coords)
    // 30 steady + 1 recovery; spike rejected.
    expect(track.t.length).toBe(31)
  })

  it('drops a gross spike in horizontal position after warmup', () => {
    const t0 = new Date(Date.UTC(2024, 0, 1, 10, 0, 0))
    const lonAt = m => 10 + m * (1 / 78000)
    const coords = []
    for (let i = 0; i < 30; i++)
      coords.push(Coord.deg(
        45, lonAt(7 * i), 1000, new Date(t0.getTime() + i * 1000)))
    // Spike: 500m east of where we should be
    coords.push(Coord.deg(
      45, lonAt(7 * 30 + 500), 1000, new Date(t0.getTime() + 30000)))
    coords.push(Coord.deg(
      45, lonAt(7 * 31), 1000, new Date(t0.getTime() + 31000)))
    const track = new Track(coords)
    expect(track.t.length).toBe(31)
  })

  it('recovers after a long gap with no accepted measurements', () => {
    // Steady flight, then 60 seconds later resume far away. The Kalman
    // predicted variance has grown enough that the new point is accepted.
    const t0 = new Date(Date.UTC(2024, 0, 1, 10, 0, 0))
    const lonAt = m => 10 + m * (1 / 78000)
    const coords = []
    for (let i = 0; i < 30; i++)
      coords.push(Coord.deg(
        45, lonAt(7 * i), 1000, new Date(t0.getTime() + i * 1000)))
    // Resume 60s later; the pilot really is somewhere new
    coords.push(Coord.deg(
      45, lonAt(7 * 30 + 400), 1050, new Date(t0.getTime() + 90000)))
    const track = new Track(coords)
    expect(track.t.length).toBe(31)  // resumed point accepted
  })
})


describe('Track analysis basics', () => {
  it('computes bounds', () => {
    const track = new Track(synth({n: 20, dEle: 10}))
    // _filter applies an RTS Kalman smoother that introduces sub-meter
    // shrinkage even on synthetic uniform-velocity input.
    expect(track.bounds.ele.min).toBeCloseTo(1000, -1)
    expect(track.bounds.ele.max).toBeCloseTo(1190, -1)
  })

  it('detects elevation data', () => {
    const noEle = synth({n: 20, ele0: 0, dEle: 0})
    const track = new Track(noEle)
    expect(track.elevationData).toBe(false)

    const withEle = synth({n: 20, dEle: 5})
    const track2 = new Track(withEle)
    expect(track2.elevationData).toBe(true)
  })

  it('cumulative distance is monotonically non-decreasing', () => {
    const track = new Track(synth({n: 30}))
    for (let i = 1; i < track.s.length; i++)
      expect(track.s[i - 1] <= track.s[i]).toBe(true)
  })

  it('total altitude gain matches a steady climb', () => {
    const track = new Track(synth({n: 30, dEle: 5}))
    // 29 segments * 5m = 145m, give or take Kalman-smoother shrinkage
    expect(track.totalDzPositive).toBeCloseTo(145, -1)
  })

  it('derived series have length n', () => {
    const track = new Track(synth({n: 30}))
    expect(track.speed.length   ).toBe(track.t.length)
    expect(track.climb.length   ).toBe(track.t.length)
    expect(track.tec.length     ).toBe(track.t.length)
    expect(track.progress.length).toBe(track.t.length)
  })
})


describe('Track segmentation', () => {
  it('detects a long steady climb as a thermal', () => {
    // 200 seconds of climbing 2 m/s with little horizontal progress
    const t0 = new Date(Date.UTC(2024, 0, 1, 10, 0, 0))
    const coords = []
    for (let i = 0; i < 200; i++) {
      // Tiny horizontal motion so progress is low; vertical climb dominates
      coords.push(Coord.deg(
        45 + i * 1e-6,
        10 + i * 1e-6,
        1000 + i * 2,
        new Date(t0.getTime() + i * 1000)))
    }
    const track = new Track(coords)
    expect(track.thermals.length).toBeGreaterThan(0)
  })

  it('detects a long straight glide', () => {
    // 200 seconds of straight horizontal flight, gentle descent
    const t0 = new Date(Date.UTC(2024, 0, 1, 10, 0, 0))
    const coords = []
    for (let i = 0; i < 300; i++)
      coords.push(Coord.deg(
        45,
        10 + i * 0.0001,  // ~11 m/sample, ~40 km/h
        2000 - i * 0.5,   // gentle 0.5 m/s sink
        new Date(t0.getTime() + i * 1000)))
    const track = new Track(coords)
    expect(track.glides.length).toBeGreaterThan(0)
  })
})


describe('Track.coordAt', () => {
  it('clamps before track', () => {
    const track = new Track(synth({n: 20}))
    const before = new Date(track.t[0] * 1000 - 100000)
    const c = track.coordAt(before)
    expect(c.lat).toBe(track.lat[0])
    expect(c.lon).toBe(track.lon[0])
    expect(c.ele).toBe(track.ele[0])
  })

  it('clamps after track', () => {
    const track = new Track(synth({n: 20}))
    const last = track.t.length - 1
    const after = new Date(track.t[last] * 1000 + 100000)
    const c = track.coordAt(after)
    expect(c.lat).toBe(track.lat[last])
    expect(c.lon).toBe(track.lon[last])
    expect(c.ele).toBe(track.ele[last])
  })

  it('returns exact sample at sample time', () => {
    const track = new Track(synth({n: 20}))
    const c = track.coordAt(new Date(track.t[5] * 1000))
    expect(c.lat).toBe(track.lat[5])
    expect(c.lon).toBe(track.lon[5])
    expect(c.ele).toBe(track.ele[5])
  })

  it('interpolates between samples', () => {
    const track = new Track(synth({n: 20, dtSec: 10, lonStep: 0.001}))
    const mid = new Date(track.t[5] * 1000 + 5000)
    const c = track.coordAt(mid)
    // halfway between samples 5 and 6 in lon
    const expectedLon = (track.lonDeg(5) + track.lonDeg(6)) / 2
    expect(Math.abs(c.lonDeg - expectedLon) < 1e-6).toBe(true)
  })
})


describe('Track.toPlain / fromPlain round-trip', () => {
  // Build a track with thermals/glides so the analysis arrays have
  // entries to round-trip; lonStep is small (paraglider speeds) and we
  // include a long climb segment to trigger thermal detection.
  const buildEnriched = () => {
    const fixes = []
    const n = 60
    const t0 = new Date(Date.UTC(2024, 5, 15, 10, 0, 0))
    for (let i = 0; i < n; i++) {
      // First half: climb at 2 m/s. Second half: glide.
      const climb = i < n / 2 ? i * 2 : (n / 2) * 2 - (i - n / 2) * 0.5
      fixes.push(Coord.deg(45, 10 + i * 0.0001, 1000 + climb,
                           new Date(t0.getTime() + i * 1000)))
    }
    return new Track(fixes)
  }

  it('preserves all typed array data verbatim', () => {
    const t  = buildEnriched()
    const p  = t.toPlain()
    const t2 = Track.fromPlain(p)
    expect(t2.lat).toBe(t.lat)              // typed-array reference identity
    expect(t2.lon).toBe(t.lon)
    expect(t2.ele).toBe(t.ele)
    expect(t2.t).toBe(t.t)
    expect(t2.s).toBe(t.s)
    expect(t2.speed).toBe(t.speed)
    expect(t2.climb).toBe(t.climb)
    expect(t2.tec).toBe(t.tec)
    expect(t2.progress).toBe(t.progress)
  })

  it('preserves header scalars', () => {
    const t  = buildEnriched()
    t.pilotName = 'Test Pilot'
    t.gliderType = 'TestWing'
    t.filename = 'a.igc'
    const t2 = Track.fromPlain(t.toPlain())
    expect(t2.pilotName).toBe('Test Pilot')
    expect(t2.gliderType).toBe('TestWing')
    expect(t2.filename).toBe('a.igc')
    expect(t2.dayOffset).toBe(t.dayOffset)
    expect(t2.elevationData).toBe(t.elevationData)
    expect(t2.totalDzPositive).toBe(t.totalDzPositive)
  })

  it('rebuilds bounds objects with matching min/max', () => {
    const t  = buildEnriched()
    const t2 = Track.fromPlain(t.toPlain())
    for (const k of ['ele', 't', 'speed', 'climb', 'tec']) {
      expect(t2.bounds[k].min).toBe(t.bounds[k].min)
      expect(t2.bounds[k].max).toBe(t.bounds[k].max)
    }
  })

  it('rebuilt bounds.time tuple holds Date instances', () => {
    const t  = buildEnriched()
    const t2 = Track.fromPlain(t.toPlain())
    expect(t2.bounds.time.min).toBeInstanceOf(Date)
    expect(t2.bounds.time.max).toBeInstanceOf(Date)
    expect(t2.bounds.time.min.getTime()).toBe(t.bounds.time.min.getTime())
    expect(t2.bounds.time.max.getTime()).toBe(t.bounds.time.max.getTime())
  })

  it('preserves analysis arrays', () => {
    const t  = buildEnriched()
    const t2 = Track.fromPlain(t.toPlain())
    expect(t2.thermals).toBe(t.thermals)
    expect(t2.glides).toBe(t.glides)
    expect(t2.dives).toBe(t.dives)
  })

  it('reconstructed track produces matching coordAt result', () => {
    const t  = buildEnriched()
    const t2 = Track.fromPlain(t.toPlain())
    const dt = new Date(t.t[5] * 1000 + 500)
    const a = t.coordAt(dt)
    const b = t2.coordAt(dt)
    expect(b.lat).toBe(a.lat)
    expect(b.lon).toBe(a.lon)
    expect(b.ele).toBe(a.ele)
  })
})
