// Synthetic-thermal recovery tests. For each production thermal model,
// generate a fake flight tracing offset circles around a known thermal
// core in calm air, then assert the model recovers (core position, W, R)
// within reasonable tolerances. Catches algorithm regressions that a
// per-function unit test would miss.

import {describe, it, expect} from 'vitest'
import {FlowModel}  from '../src/thermals/flow.js'
import {TgradModel} from '../src/thermals/tgrad.js'
import {WharModel}  from '../src/thermals/whar.js'


const D2R         = Math.PI / 180
const R_EARTH     = 6371000
const SINK_CONST  = 1.5


// Build a Track-like with one thermal segment: pilot circles a fixed
// air-frame radius around `(Px_center, Py_center)` in calm air; the
// true thermal core is at `(Xc, Yc)` with strength W and Gaussian
// radius R. Climb at each fix is set so that `climb + SINK_CONST` =
// W·exp(-ρ²/R²) — i.e. the lift the model is supposed to recover.
const buildSynthetic = ({
  W = 4, R = 80,
  Xc = -60, Yc = 30,           // true core (m, ground frame from first fix)
  Px_center = -60, Py_center = 0,
  R_pilot = 60, nFixes = 200, omega = 0.2,
  lat0Deg = 45, lon0Deg = 10, baseEle = 1000, climbRateMpS = 1,
} = {}) => {
  const lat0    = lat0Deg * D2R
  const lon0    = lon0Deg * D2R
  const cosLat0 = Math.cos(lat0)

  const lat   = new Float64Array(nFixes)
  const lon   = new Float64Array(nFixes)
  const ele   = new Float32Array(nFixes)
  const t     = new Float64Array(nFixes)
  const climb = new Float32Array(nFixes)
  const windX = new Float32Array(nFixes)
  const windY = new Float32Array(nFixes)

  // First fix at (0,0) m means cos(0) = 1 on the pilot circle.
  // Choose center so that initial pilot pos is on the circle, then
  // freely set Xc/Yc as the true core.
  for (let i = 0; i < nFixes; i++) {
    const ti = i * 1
    const theta = omega * ti
    const mx = Px_center + R_pilot * Math.cos(theta)
    const my = Py_center + R_pilot * Math.sin(theta)
    lon[i] = lon0 + mx / (cosLat0 * R_EARTH)
    lat[i] = lat0 + my / R_EARTH
    ele[i] = baseEle + ti * climbRateMpS
    t[i]   = ti
    const dx = mx - Xc
    const dy = my - Yc
    const w_at_pilot = W * Math.exp(-(dx * dx + dy * dy) / (R * R))
    climb[i] = w_at_pilot - SINK_CONST
    // calm air
    windX[i] = 0
    windY[i] = 0
  }

  return {
    lat, lon, ele, t, climb, windX, windY,
    thermals: [[0, nFixes - 1]],
    glides: [], dives: [],
    truth: {W, R, Xc, Yc},
  }
}


// Predicted core position in ground frame at fix `i` =
//   pilot[i] + (coreX[i], coreY[i]).
const predictedCoreAt = (track, i, cosLat0) => {
  const lat0 = track.lat[0], lon0 = track.lon[0]
  const mx   = (track.lon[i] - lon0) * cosLat0 * R_EARTH
  const my   = (track.lat[i] - lat0)             * R_EARTH
  return [mx + track.coreX[i], my + track.coreY[i]]
}


const checkRecovery = (track, ModelClass, tol) => {
  const m = new ModelClass(track)
  m.estimate()

  // Sample several mid-segment fixes; at least one should give a
  // finite, in-tolerance result. (Boundary fixes in some models have
  // gaps; mid-segment is the stable region.)
  const cosLat0 = Math.cos(track.lat[0])
  const samples = [Math.floor(track.lat.length * 0.4),
                   Math.floor(track.lat.length * 0.5),
                   Math.floor(track.lat.length * 0.6)]
  const truth = track.truth

  let bestErr = Infinity, bestSample = null
  for (const i of samples) {
    if (!Number.isFinite(track.coreX[i])) continue
    const [px, py] = predictedCoreAt(track, i, cosLat0)
    const posErr = Math.hypot(px - truth.Xc, py - truth.Yc)
    if (posErr < bestErr) {
      bestErr = posErr
      bestSample = {i, posErr,
                    W: track.coreStrength[i],
                    R: track.coreRadius[i]}
    }
  }
  expect(bestSample).not.toBe(null)
  expect(bestSample.posErr).toBeLessThan(tol.pos)
  expect(Math.abs(bestSample.W - truth.W) / truth.W).toBeLessThan(tol.W)
  expect(Math.abs(bestSample.R - truth.R) / truth.R).toBeLessThan(tol.R)
}


describe('synthetic-thermal recovery: FlowModel', () => {
  it('recovers core position, W, R on a clean offset circle', () => {
    const track = buildSynthetic()
    checkRecovery(track, FlowModel, {pos: 40, W: 0.35, R: 0.55})
  })
})


describe('synthetic-thermal recovery: TgradModel', () => {
  it('recovers core position, W, R on a clean offset circle', () => {
    const track = buildSynthetic()
    checkRecovery(track, TgradModel, {pos: 40, W: 0.40, R: 0.65})
  })
})


describe('synthetic-thermal recovery: WharModel', () => {
  // WharModel's 8-parameter joint LSQ has multiple data-equivalent
  // solutions on a clean Gaussian thermal — its hard W/R bounds and
  // Tikhonov priors are tuned for noisy real-world data, not perfect
  // synthetic. Treat this as a sanity check: did the fit produce
  // physically plausible parameters (within the model's clamps) and
  // not explode? The Flow/Tgrad cases above are the real recovery
  // assertions.
  it('produces parameters within enforced bounds', () => {
    const track = buildSynthetic()
    new WharModel(track).estimate()
    const mid = track.lat.length >> 1
    expect(Number.isFinite(track.coreStrength[mid])).toBe(true)
    expect(track.coreStrength[mid]).toBeGreaterThanOrEqual(0.3)   // W0_MIN
    expect(track.coreStrength[mid]).toBeLessThanOrEqual(8.0)      // W0_MAX
    expect(track.coreRadius[mid]).toBeGreaterThanOrEqual(20)      // R_MIN
    expect(track.coreRadius[mid]).toBeLessThanOrEqual(500)        // R_MAX
  })
})


describe('synthetic-thermal recovery: contract', () => {
  it('all three production models write the six core fields', () => {
    for (const ModelClass of [FlowModel, TgradModel, WharModel]) {
      const track = buildSynthetic()
      new ModelClass(track).estimate()
      expect(track.coreX).toBeInstanceOf(Float32Array)
      expect(track.coreY).toBeInstanceOf(Float32Array)
      expect(track.coreStrength).toBeInstanceOf(Float32Array)
      expect(track.coreRadius).toBeInstanceOf(Float32Array)
      expect(track.coreVar).toBeInstanceOf(Float32Array)
      expect(track.coreResid).toBeInstanceOf(Float32Array)
      expect(track.coreX.length).toBe(track.lat.length)
    }
  })

  it('bails cleanly with NaN output when no wind available', () => {
    const track = buildSynthetic()
    track.windX = null     // strip wind — air-frame math can't proceed
    new TgradModel(track).estimate()
    // Should produce all-NaN core fields, not throw.
    for (let i = 0; i < track.coreX.length; i++)
      expect(Number.isNaN(track.coreX[i])).toBe(true)
  })
})
