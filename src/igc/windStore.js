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
// per-measurement weight = q · (a · t) where:
//   q = quality                         (0..1, scaled at 100/5)
//   a = (2/(altdiff² + 1)) - 1          (1 at altdiff=0, → 0 at altdiff=1)
//   t = K(1 - tdiff) / (tdiff² + K)     (sharply peaked at tdiff=0)
//
// XCSoar's manual-override (quality==6) branch is dropped — we have
// no manual wind input. XCSoar's `time < m.t` causality check is
// also dropped because we process recorded data and a measurement in
// the future is just as informative as one in the past.
//
// We shorten TIME_RANGE from XCSoar's 1 hour to 5 minutes so the hard
// cutoff matches "we don't know the wind anymore" intuition. The
// time-weight curve shape is preserved (k=0.0025 in normalized time).

const TIME_RANGE  = 300                   // s, hard age cutoff
const ALT_RANGE   = 1000                  // m, hard altitude cutoff
const K           = 0.0025                // time-weighting shape constant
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
      const aa = ((2 / (adiff * adiff + 1)) - 1) * REL_ALT
      const tt = K * (1 - tdiff) / (tdiff * tdiff + K) * REL_TIME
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
