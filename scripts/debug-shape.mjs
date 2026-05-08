// Hypothesis: the shape of the rendered "core line" is dominated by
// the altitude-binned mean of the pilot's own positions, not by the
// algorithm's coreX/coreY offsets. The algorithms differ mainly in
// the offset they apply, not the shape they trace.
//
// Test: for thermal segment T20, compute per altitude-band the mean
// pilot position and the mean (coreX, coreY) offset under each of the
// 4 algorithms. If the mean offsets vary slowly compared to the per-
// band pilot mean, my hypothesis is right.

import {readFileSync} from 'fs'
import IGCParser from 'igc-parser'
import {trackFromParsed} from '../src/igc/parser.js'

const text = readFileSync('/mnt/user-data/uploads/2026-04-26-XCT-JCO-01.igc', 'utf8')
const parsed = IGCParser.parse(text, {lenient: true})
const track = trackFromParsed(parsed, 'JCO')

const BAND_HEIGHT = 50
const R_E = 6371000
const cosLat0 = Math.cos(track.lat[track.lat.length >> 1])
const toDeg = 180 / Math.PI

const segIdx = 20
const [a, b] = track.thermals[segIdx - 1]

console.log(`T${segIdx}: ${b - a + 1} fixes`)
console.log(`band\tpilot_lon_mean\tpilot_lat_mean\toffset_ekf(x,y)\toffset_lsq(x,y)\toffset_grad(x,y)\toffset_poly(x,y)`)

const knotData = new Map()
for (let i = a; i <= b; i++) {
  const e = track.ele[i]
  const ks = Math.floor(e / BAND_HEIGHT)
  for (const k of [ks, ks + 1]) {
    const dh = Math.abs(e - k * BAND_HEIGHT)
    if (BAND_HEIGHT / 2 < dh) continue
    let kn = knotData.get(k)
    if (!kn) {
      kn = {n: 0, sumLon: 0, sumLat: 0,
            ekfX: 0, ekfY: 0, ekfN: 0,
            lsqX: 0, lsqY: 0, lsqN: 0,
            grdX: 0, grdY: 0, grdN: 0,
            polX: 0, polY: 0, polN: 0}
      knotData.set(k, kn)
    }
    kn.n++
    kn.sumLon += track.lon[i]
    kn.sumLat += track.lat[i]
    if (Number.isFinite(track.coreX_ekf[i])) {
      kn.ekfX += track.coreX_ekf[i]; kn.ekfY += track.coreY_ekf[i]; kn.ekfN++
    }
    if (Number.isFinite(track.coreX_lsq[i])) {
      kn.lsqX += track.coreX_lsq[i]; kn.lsqY += track.coreY_lsq[i]; kn.lsqN++
    }
    if (Number.isFinite(track.coreX_grad[i])) {
      kn.grdX += track.coreX_grad[i]; kn.grdY += track.coreY_grad[i]; kn.grdN++
    }
    if (Number.isFinite(track.coreX_poly[i])) {
      kn.polX += track.coreX_poly[i]; kn.polY += track.coreY_poly[i]; kn.polN++
    }
  }
}

const ks = [...knotData.keys()].sort((p, q) => p - q)
// Print pilot position relative to first knot's pilot mean, in meters
const k0 = ks[0]
const k0d = knotData.get(k0)
const pilotLon0 = k0d.sumLon / k0d.n
const pilotLat0 = k0d.sumLat / k0d.n

for (const k of ks) {
  const kn = knotData.get(k)
  const plon = kn.sumLon / kn.n
  const plat = kn.sumLat / kn.n
  const dx = (plon - pilotLon0) * cosLat0 * R_E
  const dy = (plat - pilotLat0) * R_E
  const ex = kn.ekfN ? kn.ekfX / kn.ekfN : NaN
  const ey = kn.ekfN ? kn.ekfY / kn.ekfN : NaN
  const lx = kn.lsqN ? kn.lsqX / kn.lsqN : NaN
  const ly = kn.lsqN ? kn.lsqY / kn.lsqN : NaN
  const gx = kn.grdN ? kn.grdX / kn.grdN : NaN
  const gy = kn.grdN ? kn.grdY / kn.grdN : NaN
  const px = kn.polN ? kn.polX / kn.polN : NaN
  const py = kn.polN ? kn.polY / kn.polN : NaN
  console.log(`k=${k} alt=${k * BAND_HEIGHT}m n=${kn.n}  pilot=(${dx.toFixed(0)},${dy.toFixed(0)})  ekf=(${ex.toFixed(0)},${ey.toFixed(0)})  lsq=(${lx.toFixed(0)},${ly.toFixed(0)})  grd=(${gx.toFixed(0)},${gy.toFixed(0)})  pol=(${px.toFixed(0)},${py.toFixed(0)})`)
}
