import {describe, it, expect} from 'vitest'
import {detectCircleMembership} from '../src/analysis/circleDetect.js'


const D2R     = Math.PI / 180
const R_EARTH = 6371000


// Build a synthetic track with one segment of pure circling and one of
// straight cruise.
const buildTrack = ({nCircle = 200, nCruise = 100, radius = 50,
                     omega = 0.2, lat0Deg = 45, lon0Deg = 10}) => {
  const lat0    = lat0Deg * D2R
  const lon0    = lon0Deg * D2R
  const cosLat0 = Math.cos(lat0)
  const n = nCircle + nCruise
  const lat = new Float64Array(n)
  const lon = new Float64Array(n)
  const t   = new Float64Array(n)

  // Phase 1: circling around the origin.
  for (let i = 0; i < nCircle; i++) {
    const x = radius * Math.cos(omega * i)
    const y = radius * Math.sin(omega * i)
    lat[i] = lat0 + y / R_EARTH
    lon[i] = lon0 + x / (R_EARTH * cosLat0)
    t[i]   = i
  }
  // Phase 2: straight east cruise from where circling left off.
  const startLon = lon[nCircle - 1]
  const startLat = lat[nCircle - 1]
  for (let i = 0; i < nCruise; i++) {
    const k = nCircle + i
    lat[k] = startLat
    lon[k] = startLon + (i + 1) * 1e-4 * D2R     // ~7 m/s east at lat=45
    t[k]   = nCircle + i
  }
  return {lat, lon, t, thermals: [[0, n - 1]]}
}


describe('detectCircleMembership', () => {
  it('flags circling fixes and clears cruise fixes', () => {
    const track = buildTrack({nCircle: 200, nCruise: 100})
    detectCircleMembership(track)
    expect(track.inCircle).toBeInstanceOf(Uint8Array)
    expect(track.inCircle.length).toBe(300)

    // Inside the circling block: most flags should be 1.
    let circling = 0
    for (let i = 20; i < 180; i++) if (track.inCircle[i]) circling++
    expect(circling).toBeGreaterThan(120)        // ≥75% of interior fixes

    // Inside the cruise block: nothing should be flagged.
    let cruiseFlagged = 0
    for (let i = 210; i < 290; i++) if (track.inCircle[i]) cruiseFlagged++
    expect(cruiseFlagged).toBe(0)
  })

  it('returns all zeros when no thermals are defined', () => {
    const t = buildTrack({nCircle: 100, nCruise: 50})
    t.thermals = []
    detectCircleMembership(t)
    let any = 0
    for (let i = 0; i < t.inCircle.length; i++) any |= t.inCircle[i]
    expect(any).toBe(0)
  })

  it('returns all zeros for an empty track', () => {
    const t = {lat: new Float64Array(0), lon: new Float64Array(0),
               t: new Float64Array(0), thermals: []}
    detectCircleMembership(t)
    expect(t.inCircle.length).toBe(0)
  })

  it('flags only the segment range when thermals is a subrange', () => {
    const track = buildTrack({nCircle: 200, nCruise: 100})
    track.thermals = [[50, 150]]            // narrower than the full circling block
    detectCircleMembership(track)
    // Fixes before the segment must be 0.
    for (let i = 0; i < 50; i++) expect(track.inCircle[i]).toBe(0)
    // Fixes after the segment must be 0.
    for (let i = 151; i < track.inCircle.length; i++) expect(track.inCircle[i]).toBe(0)
  })
})
