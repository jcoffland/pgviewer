// Coloring utilities used by the gradient track ribbon and metric panels.
// Pure JS — depends only on the analysis layer's Scale/Bounds types, no Cesium.

import {Bounds}                     from '../analysis/utils.js'
import {Scale, ZeroCenteredScale}   from '../color/scale.js'
import {defaultGradient, bilinearGradient} from '../color/color.js'


// Number of discrete colour buckets the track gradient quantises to.
export const N_BUCKETS = 32


// Union of per-flight bounds across all flights, keyed by metric.
// Returns {ele, climb, tec, speed, t}, each either null or a Bounds.
export const aggregateBounds = flights => {
  const out = {ele: null, climb: null, tec: null, speed: null, t: null}
  for (const f of flights)
    for (const k of Object.keys(out)) {
      const b = f.track.bounds[k]
      if (!b) continue
      if (!out[k]) out[k] = new Bounds(b.tuple())
      else out[k].update(b)
    }
  return out
}


// Build the colour scale for one metric key. Returns null when the
// metric isn't represented across the active flights.
export const buildScale = (key, bounds) => {
  switch (key) {
    case 'climb':
      if (!bounds.climb) return null
      return new ZeroCenteredScale(
        [Math.max(-5, bounds.climb.min), Math.min(5, bounds.climb.max)],
        'climb', bilinearGradient)
    case 'tec':
      if (!bounds.tec) return null
      return new ZeroCenteredScale(
        bounds.tec.tuple(), 'tec', bilinearGradient)
    case 'altitude':
      if (!bounds.ele) return null
      return new Scale(bounds.ele.tuple(), 'altitude', defaultGradient)
    case 'speed':
      if (!bounds.speed) return null
      return new Scale(bounds.speed.tuple(), 'speed', defaultGradient)
    case 'time':
      if (!bounds.t) return null
      return new Scale(bounds.t.tuple(), 'time', defaultGradient)
    default: return null
  }
}


// Per-segment scalar that drives the gradient colour for fix index i
// (segment between i and i+1).
export const segmentValue = (track, key, i) => {
  switch (key) {
    case 'climb':    return track.climb[i]
    case 'tec':      return track.tec[i]
    case 'speed':    return track.speed[i]
    case 'altitude': return (track.ele[i] + track.ele[i + 1]) / 2
    case 'time':     return (track.t[i] + track.t[i + 1]) / 2
    default:         return null
  }
}
