// What's the cosine fit producing on the synthetic data?
import {fitCirclesInSegment} from '../src/igc/circlingWind.js'

const R_EARTH = 6371000
const lat0 = 45 * Math.PI / 180

const n = 100, airSpeed = 10, omega = 2 * Math.PI / 16
const wind = {x: 3, y: 0}
let x = 0, y = 0, h = 0
const lat = new Float64Array(n)
const lon = new Float64Array(n)
const ele = new Float32Array(n)
const t   = new Float64Array(n)
const cosLat = Math.cos(lat0)
const lon0 = 10 * Math.PI / 180
for (let i = 0; i < n; i++) {
  lon[i] = lon0 + x / (R_EARTH * cosLat)
  lat[i] = lat0 + y / R_EARTH
  ele[i] = 1000
  t[i]   = i
  x += (airSpeed * Math.cos(h) + wind.x)
  y += (airSpeed * Math.sin(h) + wind.y)
  h += omega
}

// Now compute ground velocity / heading the same way windModel does
const gx = new Float64Array(n)
const gy = new Float64Array(n)
const trackHd = new Float64Array(n)
for (let i = 0; i < n; i++) {
  const iPrev = 0 < i ? i - 1 : i
  const iNext = i < n - 1 ? i + 1 : i
  const dt = t[iNext] - t[iPrev]
  const dx = (lon[iNext] - lon[iPrev]) * cosLat * R_EARTH / dt
  const dy = (lat[iNext] - lat[iPrev]) * R_EARTH / dt
  gx[i] = dx
  gy[i] = dy
  trackHd[i] = Math.atan2(dx, dy)
}

console.log('Ground speeds:')
for (let i = 0; i < 20; i += 2)
  console.log(`  i=${i}: gx=${gx[i].toFixed(2)} gy=${gy[i].toFixed(2)} |g|=${Math.hypot(gx[i], gy[i]).toFixed(2)} hd=${(trackHd[i]*180/Math.PI).toFixed(1)}°`)

const out = fitCirclesInSegment(0, n - 1, t, ele, gx, gy, trackHd)
console.log(`\n${out.length} circles fit:`)
for (const f of out)
  console.log(`  tCenter=${f.tCenter.toFixed(0)} alt=${f.alt} (wx,wy)=(${f.wx.toFixed(2)}, ${f.wy.toFixed(2)}) |w|=${Math.hypot(f.wx, f.wy).toFixed(2)} q=${f.quality}`)
