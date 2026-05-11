// Hampel filter for 2D vector measurements (e.g. per-circle wind fits).
//
// For each point, compute the median of its `half`-sized neighbour
// window (excluding itself) in each axis. Build a distance buffer of
// the neighbours' offsets from that median; the median of those
// distances is the MAD. A point survives if its own offset from the
// neighbour median is within `k · max(MAD, madMin)`. The MAD floor
// prevents rejection of legitimate small variations when neighbours
// happen to agree very closely.
//
// `half`-windows shorter than `minN` after edge clipping pass-through
// untouched (not enough neighbours to estimate scale reliably).

const DEFAULTS = {
  half:   4,    // window half-width (neighbours per side)
  k:      3,    // MAD multiplier; reject if dev > k · MAD
  minN:   4,    // skip filtering if fewer neighbours available
  madMin: 0.1,  // MAD floor
}


export class HampelFilter {
  constructor(opts = {}) {
    this.half   = opts.half   ?? DEFAULTS.half
    this.k      = opts.k      ?? DEFAULTS.k
    this.minN   = opts.minN   ?? DEFAULTS.minN
    this.madMin = opts.madMin ?? DEFAULTS.madMin
  }

  // Filter a list of {wx, wy, ...} records, returning a new array of
  // survivors. Properties other than wx/wy pass through untouched.
  filter(fits) {
    const n = fits.length
    if (n < this.minN) return fits.slice()
    const {half, k, minN, madMin} = this
    const out = []
    const dxBuf   = new Float64Array(2 * half)
    const dyBuf   = new Float64Array(2 * half)
    const distBuf = new Float64Array(2 * half)
    for (let i = 0; i < n; i++) {
      const lo = Math.max(0, i - half)
      const hi = Math.min(n - 1, i + half)
      let m = 0
      for (let j = lo; j <= hi; j++) {
        if (j == i) continue
        dxBuf[m] = fits[j].wx
        dyBuf[m] = fits[j].wy
        m++
      }
      if (m < minN) {out.push(fits[i]); continue}
      const medX = median(dxBuf, m)
      const medY = median(dyBuf, m)
      for (let c = 0; c < m; c++)
        distBuf[c] = Math.hypot(dxBuf[c] - medX, dyBuf[c] - medY)
      const mad = Math.max(madMin, median(distBuf, m))
      const dev = Math.hypot(fits[i].wx - medX, fits[i].wy - medY)
      if (dev <= k * mad) out.push(fits[i])
    }
    return out
  }
}


// Median of the first `len` values of a (the buffer may have stale
// values past len). Sorts in place. Linear-time selection would be
// faster but len is small (≤ 2 · half).
const median = (a, len) => {
  const copy = a.slice(0, len)
  copy.sort((p, q) => p - q)
  const mid = len >> 1
  return len % 2 ? copy[mid] : 0.5 * (copy[mid - 1] + copy[mid])
}
