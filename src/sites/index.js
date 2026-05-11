// Nearest-takeoff lookup for paragliding sites.
//
// Loads the sorted-by-lat takeoff table once and serves spatial queries
// by binary-searching the lat band, filtering candidates by lon, and
// computing equirectangular distance for the survivors.
//
// Returns {name, iso, country, distanceM, geoidOffset} for the closest
// takeoff within MAX_M, or null when nothing's near. The country full
// name is resolved here so callers don't need countries.json.
// geoidOffset is EGM96 mean-sea-level above the WGS84 ellipsoid in
// meters, baked in at build time so the runtime doesn't need the
// EGM96 grid; consumers add it to orthometric IGC altitudes when
// handing positions to Cesium.

import takeoffsRaw  from './takeoffs.json'
import countries    from './countries.json'

const MAX_M       = 5000
const M_PER_DEG   = 111000          // mean meters per degree latitude
const MAX_DLAT_R  = (MAX_M / M_PER_DEG) * Math.PI / 180
const N           = takeoffsRaw.length

// Eager unpack into typed arrays. ~80 KB at runtime, parsed once.
const latRad  = new Float32Array(N)
const lonRad  = new Float32Array(N)
const offsets = new Float32Array(N)
const names   = new Array(N)
const isos    = new Array(N)
{
  const D2R = Math.PI / 180
  for (let i = 0; i < N; i++) {
    const t = takeoffsRaw[i]
    latRad[i]  = t[0] * D2R
    lonRad[i]  = t[1] * D2R
    names[i]   = t[2]
    isos[i]    = t[3]
    offsets[i] = t[4] || 0
  }
}


// Binary search for the lowest index i with latRad[i] >= target.
const lowerBound = target => {
  let lo = 0
  let hi = N
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (latRad[mid] < target) lo = mid + 1
    else hi = mid
  }
  return lo
}


// Find nearest takeoff within 5km of the given lat/lon (radians).
// Returns null if nothing's close enough.
export const findNearestTakeoff = (qLat, qLon) => {
  const cosLat  = Math.cos(qLat)
  // dlon limit grows with 1/cos(lat); guard against poles (cosLat very small).
  const dLonMax = cosLat < 0.01 ? Math.PI : MAX_DLAT_R / cosLat

  const start = lowerBound(qLat - MAX_DLAT_R)
  const limit = qLat + MAX_DLAT_R

  let bestI = -1
  let bestD2 = Infinity
  for (let i = start; i < N && latRad[i] <= limit; i++) {
    let dLon = lonRad[i] - qLon
    // Antimeridian wrap: shortest arc.
    if (dLon < -Math.PI)     dLon += 2 * Math.PI
    else if (Math.PI < dLon) dLon -= 2 * Math.PI
    if (dLonMax < Math.abs(dLon)) continue
    const dLat = latRad[i] - qLat
    const dx = dLon * cosLat
    const d2 = dx * dx + dLat * dLat
    if (d2 < bestD2) {bestD2 = d2; bestI = i}
  }

  if (bestI < 0) return null
  const distanceM = Math.sqrt(bestD2) * M_PER_DEG * 180 / Math.PI
  if (MAX_M < distanceM) return null
  const iso = isos[bestI]
  return {
    name:    names[bestI],
    iso,
    country: countries[iso] || iso,
    distanceM,
    geoidOffset: offsets[bestI],
  }
}
