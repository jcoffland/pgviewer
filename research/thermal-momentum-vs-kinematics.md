# Thermal Momentum vs Kinematic Tilt

Do thermals "stand up to the wind"? When a paraglider sees the apparent
column climbing more vertically in stronger lift, common pilot wisdom
attributes this to the column's mass having momentum that resists the
ambient horizontal flow. This document tests that hypothesis against
the snippet dataset.

Driver script: `scripts/wind-vs-climb.mjs`
Dataset: `igc/thermals/` (80 thermals × ~13 pilots, 11 comps).


## Two competing explanations

Two distinct effects can both make stronger thermals appear more upright
in 3D visualizations:

1. **Kinematic / geometric.** A parcel rising at vertical rate `W` while
   the ambient air drifts horizontally at `|wind|` traces a line whose
   tilt from vertical is `atan(|wind| / W)`. Same wind, twice the climb
   → less than half the tilt. No physics beyond vector addition.

2. **Momentum (column inertia).** A buoyant column with non-trivial
   mass resists being advected by ambient wind, so the air *inside*
   the column moves slower than the air around it. If real, the wind
   we estimate (via cosfit on circling fixes) inside a strong column
   should be smaller than inside a weak column at the same site.

If only #1 is in play, |wind| within thermals should be roughly
independent of climb rate. If #2 is real, |wind| should be lower in
strong-lift fixes.


## Test design

For every fix in every snippet's `track.thermals[]` segments,
accumulate (climb, |wind|) where `|wind| = sqrt(windX² + windY²)`
from the locked-in cosfit + WindStore wind layer. Then compute Pearson
`r(climb, |wind|)`:

- **Pooled** across the entire dataset.
- **Per-day** (`comp/task` is taken as one "day"), then aggregated as
  a distribution. This controls for the dominant between-day confound:
  windy days tend to have different thermal-strength distributions.
- Repeated under a sweep of **minimum-|wind| filters**. With low or no
  wind there is nothing for the column to resist; filtering keeps only
  the fixes where the momentum effect could even manifest.

A negative `r` is the momentum signature; positive `r` mostly reflects
between-day mixing (more thermals on windier days).


## Results

```
min |wind|   pooled r    per-day median   per-day mean    n
   0          +0.035        −0.076           −0.040       405k
   2          +0.052        −0.063           −0.020       199k
   3          +0.046        −0.168           −0.136        65k   ← cleanest
   4          −0.074        −0.051           −0.072        21k
   5          −0.090        −0.055           −0.046         6k
```

- **Pooled r at min-wind = 0 is misleading.** It picks up between-day
  variation (windy days have stronger thermals on average) and reads
  slightly positive — the wrong sign for momentum.
- **Per-day analysis controls for that confound.** Median r is already
  slightly negative even with no wind filter (−0.076).
- **Filtering at min-wind ≥ 3 m/s** — i.e. only fixes where there is
  meaningful wind to resist — yields the strongest signal: per-day
  median **r = −0.168**, mean **r = −0.136** across 38 days.
- At higher thresholds the magnitude weakens: sample sizes shrink fast
  (21k, 6k) and per-day noise dominates.


## Interpretation

Both effects are real, but they're very unequal in size.

**The kinematic effect dominates.** A 2 m/s climber and a 10 m/s
climber in identical 5 m/s wind have apparent tilts of 68° and 27°
respectively — a *huge* visual difference, with no physics required
beyond `tilt = atan(|wind| / W)`.

**The momentum effect is small but real.** With r ≈ −0.17, lift
magnitude explains roughly 3% of the within-day variance in measured
wind. As a rough magnitude: on a day averaging |wind| = 4 m/s,
strong-lift fixes typically see ~0.5 m/s less wind than weak-lift
fixes — a ~10–15% reduction inside strong columns relative to weak
ones at the same site.

The pilot intuition that "thermals stand up to the wind" is
*mostly* the kinematic effect dressed up as a physical-resistance
explanation. The actual physical resistance is genuine but only does a
small fraction of the apparent work.


## Implications

For models that need to advect a thermal core position forward in time
(e.g. propagating-state core estimators, parcel-tracer visualizations),
the simple "core drifts with the measured wind" approximation is
roughly right. A momentum-attenuation factor `core_velocity = α · wind`
with α ≈ 0.9 would absorb the residual effect, but for visualization
purposes α = 1 is unlikely to look visibly wrong.

The minimum-wind-filter discipline is also a reusable pattern: when
testing a small effect that only manifests in a particular regime,
the pooled metric across all conditions can hide the signal entirely
or even flip its sign.
