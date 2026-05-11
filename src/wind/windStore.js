// Wind measurement store. Adapted from XCSoar's WindMeasurementList
// (src/Computer/Wind/MeasurementList.cpp).
//
// XCSoar caps the store at 200 measurements and evicts by Score
// = 600·(5-quality) + age. That's right for a real-time embedded
// glide computer. We process whole flights offline, query wind at
// every fix, and want the early-flight thermals to remain queryable
// when generating wind values for later cruise segments. So we drop
// the cap; a typical flight produces a few hundred circles, fine to
// keep in memory.
//
// getWind(time, alt) returns the weighted mean over all stored
// measurements within TIME_RANGE seconds and ALT_RANGE meters, with
// per-measurement weight = q · a · t where:
//   q = quality                         (0..1, scaled at 100/5)
//   a = K_ALT(1-adiff) / (adiff² + K_ALT)
//   t = K(1 - tdiff) / (tdiff² + K)
//
// Both spatial and temporal kernels share the same shape function;
// K and K_ALT control how sharply each peaks at the query point.
// Smaller K → tighter peak. The original XCSoar formula used a fixed
// quadratic falloff for altitude (`2/(adiff²+1) - 1`) with half-max at
// 577m — far broader than the time kernel and ignoring real altitude
// shear within a thermal. Our K_ALT formulation gives parallel control.
//
// XCSoar's manual-override (quality==6) branch is dropped — we have
// no manual wind input. XCSoar's `time < m.t` causality check is
// also dropped because we process recorded data and a measurement in
// the future is just as informative as one in the past.
//
// We shorten TIME_RANGE from XCSoar's 1 hour to 5 minutes so the hard
// cutoff matches "we don't know the wind anymore" intuition.

const TIME_RANGE  = 300                   // s, hard age cutoff
const ALT_RANGE   = 1000                  // m, hard altitude cutoff
// K (time) and K_ALT (altitude) shape the smoothing kernels. Smaller
// values → tighter peak, less neighbor averaging. Larger → broader,
// more weight to distant fits.
//   K=0.05  → time half-max  ≈ 54 s
//   K_ALT=0.025 → alt  half-max ≈ 135 m
// Tuned via scripts/wind-validate.mjs (cf. research/wind-validation-
// findings.md). At these values per-pilot wind precision is ~22°
// angular σ for cosfit, with thermal-prediction quality unchanged
// vs broader/tighter alternatives. Reasonable balance between noise
// reduction and preserving real time-varying wind shifts in long
// flights. XCSoar's original K=0.0025 was much tighter (14s half-max).
const K           = 0.05
const K_ALT       = 0.025
const REL_QUALITY = 100
const REL_ALT     = 100
const REL_TIME    = 200


export class WindStore {
  constructor() {
    this.list = []                        // {t, alt, wx, wy, quality}
  }

  add(time, alt, wx, wy, quality) {
    this.list.push({t: time, alt, wx, wy, quality})
  }

  // Returns {wx, wy, found}.
  getWind(time, alt) {
    let sumWx = 0, sumWy = 0, sumW = 0
    for (let i = 0; i < this.list.length; i++) {
      const m = this.list[i]
      const tdiff = Math.abs(time - m.t) / TIME_RANGE
      if (1 <= tdiff) continue
      const adiff = Math.abs(alt - m.alt) / ALT_RANGE
      if (1 <= adiff) continue

      const qq = Math.min(5, m.quality) * REL_QUALITY / 5
      const aa = K_ALT * (1 - adiff) / (adiff * adiff + K_ALT) * REL_ALT
      const tt = K     * (1 - tdiff) / (tdiff * tdiff + K)     * REL_TIME
      const w  = qq * aa * tt
      if (w <= 0) continue
      sumWx += m.wx * w
      sumWy += m.wy * w
      sumW  += w
    }
    if (sumW <= 0) return {wx: 0, wy: 0, found: false}
    return {wx: sumWx / sumW, wy: sumWy / sumW, found: true}
  }
}
