import {describe, it, expect} from 'vitest'
import {estimateCore, Q_W, Q_RXY, R_VARIO, R_SCALE} from '../src/igc/coreModel.js'


// Synthetic track: pilot circling a fixed thermal. The thermal advects
// in ground frame at wind velocity (wx, wy); pilot's ground position
// is (core_ground + radius * unit_circle), where core_ground at time t
// is (xc + wx*t, yc + wy*t). Observed climb is W0*exp(-rho^2/R0^2) at
// the pilot's air-relative distance rho = `radius`, *minus* the polar
// sink in turn (since the EKF expects netto = climb + sink). We also
// integrate altitude so computeNettoRate can read track.ele.
const makeTrack = ({W0, R0, xc, yc, wx, wy, n, radius, period}) => {
  const lat = new Float64Array(n)
  const lon = new Float64Array(n)
  const t   = new Float64Array(n)
  const climb = new Float32Array(n)
  const ele   = new Float32Array(n)
  const windX = new Float32Array(n).fill(wx)
  const windY = new Float32Array(n).fill(wy)
  const airSpeed = new Float32Array(n).fill(10)  // 10 m/s trim
  const lat0 = 0.7
  const cosLat0 = Math.cos(lat0)
  const RE = 6371000
  // Pilot orbits at radius `radius`, period `period` seconds, airspeed
  // therefore (2*pi*radius/period). Compute bank from yaw rate.
  const v = 10
  const omega = 2 * Math.PI / period
  const phi   = Math.atan(omega * v / 9.80665)
  const cos2  = Math.cos(phi) ** 2
  const sink  = 0.001 * v ** 3 + 3.1 / (v * cos2)
  let h = 1000
  for (let i = 0; i < n; i++) {
    t[i] = i
    const phase = 2 * Math.PI * i / period
    const px = xc + wx * i + radius * Math.cos(phase)
    const py = yc + wy * i + radius * Math.sin(phase)
    lon[i] = px / (cosLat0 * RE)
    lat[i] = lat0 + py / RE
    const rho2 = radius * radius
    const lift = W0 * Math.exp(-rho2 / (R0 * R0))
    climb[i]   = lift - sink
    h += climb[i]
    ele[i] = h
  }
  return {lat, lon, t, ele, climb, windX, windY, airSpeed,
          thermals: [[0, n - 1]]}
}


describe('coreModel', () => {

  it('exports paraglider-tuned ArduSoar defaults', () => {
    expect(Q_W    ).toBe(0.05)
    expect(Q_RXY  ).toBe(0.1)
    expect(R_VARIO).toBe(0.7)
  })


  it('writes NaN arrays when thermals or wind are absent', () => {
    const n = 100
    const tr = {
      lat: new Float64Array(n), lon: new Float64Array(n),
      t: new Float64Array(n).map((_, i) => i),
      climb: new Float32Array(n),
    }
    estimateCore(tr)
    expect(tr.coreX.length).toBe(n)
    expect(tr.coreX.every(v => Number.isNaN(v))).toBe(true)
  })


  it('fills NaN arrays when thermals list is empty', () => {
    const n = 50
    const tr = {
      lat: new Float64Array(n), lon: new Float64Array(n),
      t: new Float64Array(n).map((_, i) => i),
      climb: new Float32Array(n),
      windX: new Float32Array(n).fill(2),
      windY: new Float32Array(n).fill(0),
      thermals: [],
    }
    estimateCore(tr)
    expect(tr.coreX.length).toBe(n)
    for (let i = 0; i < n; i++)
      expect(Number.isNaN(tr.coreX[i])).toBe(true)
  })


  it('skips segments shorter than the minimum', () => {
    const n = 20
    const tr = makeTrack({
      W0: 3, R0: 100, xc: 200, yc: 100, wx: 0, wy: 0,
      n, radius: 60, period: 20,
    })
    tr.thermals = [[0, 2]]
    estimateCore(tr)
    for (let i = 0; i < n; i++)
      expect(Number.isNaN(tr.coreX[i])).toBe(true)
  })


  it('skips segments with no usable wind', () => {
    const n = 100
    const tr = makeTrack({
      W0: 3, R0: 100, xc: 100, yc: 0, wx: 0, wy: 0,
      n, radius: 50, period: 20,
    })
    tr.windX.fill(NaN); tr.windY.fill(NaN)
    estimateCore(tr)
    for (let i = 0; i < n; i++)
      expect(Number.isNaN(tr.coreX[i])).toBe(true)
  })


  it('recovers core position in pilot frame (no wind)', () => {
    // Constant-radius orbit: only the local quadratic gradient W/R^2 is
    // identifiable, not W and R separately. The EKF will lean on
    // INIT_W to break the degeneracy, so this test uses W0 near INIT_W.
    const xc = 200, yc = 100, W0 = 3.5, R0 = 100
    const radius = 60, period = 24, n = 240
    const tr = makeTrack({W0, R0, xc, yc, wx: 0, wy: 0, n, radius, period})
    estimateCore(tr)
    let sumErr = 0, nGood = 0
    for (let i = 60; i < n; i++) {
      const phase = 2 * Math.PI * i / period
      const px = xc + radius * Math.cos(phase)
      const py = yc + radius * Math.sin(phase)
      const trueDx = xc - px
      const trueDy = yc - py
      const err = Math.hypot(tr.coreX[i] - trueDx, tr.coreY[i] - trueDy)
      sumErr += err; nGood++
    }
    const meanErr = sumErr / nGood
    expect(meanErr).toBeLessThan(20)
  })


  it('recovers observation envelope from spiral path', () => {
    // For a pilot at constant radius from the core, only W*exp(-rho^2/R^2)
    // is identifiable, not W and R separately. Use a spiral path that
    // varies the pilot's distance from the core, which lets the EKF
    // distinguish the falloff curve from the peak.
    const W0 = 3, R0 = 100, n = 300, period = 24
    // Spiral radius grows from 30m to 90m linearly.
    const lat = new Float64Array(n)
    const lon = new Float64Array(n)
    const t   = new Float64Array(n)
    const climb = new Float32Array(n)
    const ele   = new Float32Array(n)
    const windX = new Float32Array(n).fill(0)
    const windY = new Float32Array(n).fill(0)
    const airSpeed = new Float32Array(n).fill(10)
    const lat0 = 0.7, cosLat0 = Math.cos(lat0), RE = 6371000
    // Bank-corrected polar sink at v=10 with omega = 2*pi/period.
    const v = 10
    const phi = Math.atan(2 * Math.PI / period * v / 9.80665)
    const sink = 0.001 * v ** 3 + 3.1 / (v * Math.cos(phi) ** 2)
    let h = 1000
    for (let i = 0; i < n; i++) {
      t[i] = i
      const r = 30 + 60 * i / (n - 1)
      const phase = 2 * Math.PI * i / period
      const px = r * Math.cos(phase)
      const py = r * Math.sin(phase)
      lon[i] = px / (cosLat0 * RE)
      lat[i] = lat0 + py / RE
      const lift = W0 * Math.exp(-(r * r) / (R0 * R0))
      climb[i] = lift - sink
      h += climb[i]
      ele[i] = h
    }
    const tr = {lat, lon, t, ele, climb, windX, windY, airSpeed,
                thermals: [[0, n - 1]]}
    estimateCore(tr)
    // Predicted observation = W*exp(-(x^2+y^2)/R^2) at each fix should
    // match the netto rate (lift). This is what's identifiable.
    let sumErr = 0, count = 0
    for (let i = 100; i < n; i++) {
      const W = tr.coreStrength[i]
      const R = tr.coreRadius[i] / R_SCALE        // undo post-hoc scaling
      const x = tr.coreX[i], y = tr.coreY[i]
      const pred = W * Math.exp(-(x*x + y*y) / (R*R))
      sumErr += Math.abs(pred - (tr.climb[i] + sink)); count++
    }
    expect(sumErr / count).toBeLessThan(0.3)
  })


  it('produces finite estimates with wind drift', () => {
    const n = 240
    const tr = makeTrack({
      W0: 2.5, R0: 80, xc: 100, yc: 50, wx: 3, wy: 1,
      n, radius: 50, period: 22,
    })
    estimateCore(tr)
    let nFinite = 0
    for (let i = 30; i < n; i++)
      if (Number.isFinite(tr.coreX[i])) nFinite++
    expect(nFinite).toBeGreaterThan(150)
  })

})
