import {describe, it, expect} from 'vitest'
import {Coord} from '../src/analysis/coord.js'
import {Track} from '../src/analysis/track.js'
import {trailingAvgSpeeds} from '../src/analysis/avgSpeed.js'


// Synthesize a track with constant ground speed by stepping lon by a
// fixed delta per second. dlon at lat=45 of 1e-4° per sec ≈ 7.86 m/s.
const constSpeedTrack = (n, dlonPerSec = 1e-4, dtSec = 1) => {
  const t0 = new Date(Date.UTC(2024, 5, 15, 10, 0, 0))
  const fixes = []
  for (let i = 0; i < n; i++)
    fixes.push(Coord.deg(45, 10 + i * dlonPerSec, 1000,
                         new Date(t0.getTime() + i * dtSec * 1000)))
  return new Track(fixes)
}


describe('trailingAvgSpeeds', () => {
  it('first `window` seconds are NaN (warmup)', () => {
    const track = constSpeedTrack(600, 1e-4, 1)
    const avg = trailingAvgSpeeds(track, 300)
    // The first 300 seconds (indices 0..299) have insufficient history.
    for (let i = 0; i < 300; i++)
      expect(Number.isNaN(avg[i])).toBe(true)
    // After warmup, values should be finite.
    expect(Number.isFinite(avg[300])).toBe(true)
    expect(Number.isFinite(avg[599])).toBe(true)
  })

  it('returns all-NaN when track shorter than 2 fixes', () => {
    const t0 = new Date(Date.UTC(2024, 5, 15, 10, 0, 0))
    const track = new Track([Coord.deg(45, 10, 1000, t0)])
    const avg = trailingAvgSpeeds(track, 300)
    expect(avg.length).toBe(1)
    expect(Number.isNaN(avg[0])).toBe(true)
  })

  it('returns all-NaN when track shorter than warmup window', () => {
    const track = constSpeedTrack(60, 1e-4, 1)  // 60 sec total
    const avg = trailingAvgSpeeds(track, 300)
    for (let i = 0; i < 60; i++)
      expect(Number.isNaN(avg[i])).toBe(true)
  })

  it('post-warmup average matches the constant track speed', () => {
    const track = constSpeedTrack(600, 1e-4, 1)
    const avg = trailingAvgSpeeds(track, 300)
    // track.speed entries are in m/s. Take the median of post-warmup
    // averages and compare to a sample of track.speed values.
    const post = []
    for (let i = 300; i < 599; i++) post.push(avg[i])
    post.sort((a, b) => a - b)
    const median = post[Math.floor(post.length / 2)]
    // track.speed is also m/s (track stores radians/m mixed; we compare
    // the trailing average to itself's speed[] which is the same units).
    const trackSpeed = track.speed[400]  // mid-track sample
    expect(Math.abs(median - trackSpeed)).toBeLessThan(0.01)
  })

  it('output length equals track length', () => {
    const track = constSpeedTrack(50, 1e-4, 1)
    const avg = trailingAvgSpeeds(track, 10)
    expect(avg.length).toBe(50)
  })

  it('returns a Float32Array', () => {
    const track = constSpeedTrack(100, 1e-4, 1)
    const avg = trailingAvgSpeeds(track, 30)
    expect(avg).toBeInstanceOf(Float32Array)
  })
})
