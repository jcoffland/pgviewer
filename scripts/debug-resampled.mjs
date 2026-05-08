import {fitCirclesInSegmentResampled} from '../src/igc/resampledWind.js'

const n = 100
const airSpeed = 10
const omega = 2 * Math.PI / 16
const wind = {x: 3, y: 0}

const t = new Float64Array(n)
const ele = new Float32Array(n)
const lat = new Float64Array(n)
const lon = new Float64Array(n)
const R = 6371000
const lat0 = 45 * Math.PI / 180
const cosLat = Math.cos(lat0)

let x = 0, y = 0, h = 0
for (let i = 0; i < n; i++) {
  t[i] = i
  ele[i] = 1000
  lon[i] = 10*Math.PI/180 + x / (R * cosLat)
  lat[i] = lat0 + y / R
  x += airSpeed * Math.cos(h) + wind.x
  y += airSpeed * Math.sin(h) + wind.y
  h += omega
}

// Compute gx/gy/trackHd same way windModel does
const gx = new Float64Array(n), gy = new Float64Array(n), th = new Float64Array(n)
for (let i = 0; i < n; i++) {
  const ip = i>0?i-1:i, iN = i<n-1?i+1:i
  const dt = t[iN] - t[ip]
  if (dt <= 0) continue
  gx[i] = (lon[iN]-lon[ip])*cosLat*R/dt
  gy[i] = (lat[iN]-lat[ip])*R/dt
  th[i] = Math.atan2(gx[i], gy[i])
}

console.log('Sample gx, gy:')
for (let i = 0; i < 20; i++) console.log(`  i=${i} gx=${gx[i].toFixed(3)} gy=${gy[i].toFixed(3)} hd=${(th[i]*180/Math.PI).toFixed(1)}°`)

const fits = fitCirclesInSegmentResampled(0, n-1, t, ele, gx, gy, th)
console.log(`\n${fits.length} circles fit:`)
for (const f of fits.slice(0, 5))
  console.log(`  i0=${f.i0} n=${f.n} wx=${f.wx.toFixed(3)} wy=${f.wy.toFixed(3)} |w|=${Math.hypot(f.wx,f.wy).toFixed(3)} q=${f.quality}`)
