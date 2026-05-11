# parband — Per-Altitude-Band Parcel-Projection Thermal Model

A thermal-core estimator that produces a per-altitude-band core
position with a smoothly-varying lift envelope `W(h)·exp(-ρ²/R(h)²)`,
fit jointly using both rising and sinking parcel observations.

Source: `src/igc/parbandCore.js`
Validator: `scripts/thermal-validate.mjs`


## Why this model exists

Earlier models in this codebase fall into two families:

1. **Eulerian/parametric** (`whar`, `atik`, `agrad`, `tik`, `col`, …):
   per-fix lift weights drive a fit (gradient triangulation, COM
   anchor, or direct Wharington-shape LSQ) that produces one core
   position estimate per fix. W and R extracted from the same data.
   These can correlate well with measured lift, but their predicted
   cores tend to *track the pilot's track* — when the pilot drifts
   off the column, the predicted core drifts with them. Numerically
   plausible, visually wrong.

2. **Lagrangian** (`pkfit`, `parcel`): treat each lift fix as an air
   parcel rising at its own observed lift rate. Project each parcel
   forward/backward in time by the wind, computing where it would have
   been at altitude `z_k`. Forms a cloud of projections; the
   top-fraction lift-weighted centroid becomes the core. Position
   estimates can sit *off* the pilot's track because the wind drift
   per-parcel depends on each parcel's lift, so different parcels land
   at different projected positions even when they originated on the
   same track.

`parband` extends the Lagrangian approach in two ways:

- **Discretized altitude bands instead of a sliding time window**.
  Cores are computed once per band. A parcel from altitude h_0
  contributes to *every* band it can reach alive, projected by that
  band's wind (which captures altitude shear).
- **A physically-motivated parametric W(h) and R(h) fit** on top of
  the band cores. Anchors the W and R estimates to a single smooth
  function across altitude rather than band-by-band wobble.


## The model in three steps

### 1. Band-level parcel projection (core positions)

The thermal segment's altitude range, padded by `BAND_PAD = 5` bands
above and below, is divided into bands of `BAND_HEIGHT_M = 25` m.

For every in-thermal fix with `netto > W_MIN = 0.3` (where
`netto = climb + SINK_CONST`), a positive-lift parcel is created at its
origin band with origin position `(x₀, y₀)` and lift `W_p`.

Per-band winds are looked up via altitude interpolation from the
WindStore-smoothed per-fix winds (we don't re-average — the wind
layer is already smoothed across altitude and time). A cumulative
sum of band winds lets each parcel's projection at any target band
be computed in O(1):

```
For parcel at origin band B₀, target band B:
  Δt_step    = BAND_HEIGHT_M / W_p
  drift_x(B) = (cumWindX[B+1] - cumWindX[B₀+1]) · Δt_step   (B > B₀)
             = -(cumWindX[B₀] - cumWindX[B]) · Δt_step       (B < B₀)
  pos_x(B)   = x₀ + drift_x(B)
```

The death horizon `T_MAX_S = 90 s` means a parcel can only
propagate while `|ΔBands| · BAND_HEIGHT / W_p < T_MAX_S` — strong
parcels survive over more bands than weak ones, with a linear-falloff
weight `1 − dt / T_MAX_S` smoothing the transition.

For each band:

1. Project every parcel to this band, keeping only those still alive.
2. Sort by `W_p` descending, take the top `max(TOP_MIN=3, ceil(N · TOP_FRAC=0.33))`.
3. Compute a lift-weighted COM of the survivors' projected positions:
   `weight = W_p · alive_weight`.

That COM is the band's core position. The same core is used for every
fix whose altitude lands in this band.

### 2. Sink parcels — the column-boundary constraint

Lift parcels alone tell us "the column is at least as wide as the
projected position of this parcel". They can push R outward without
bound.

We balance this by harvesting *sink* fixes from a window `[a − 60,
b + 60]` (60 fixes either side of the thermal segment). These are
typically the transition fixes where the pilot first crosses into
the column (lower edge) and out again (upper edge), plus the
adjacent fixes in the surrounding sink.

A sink parcel is any fix in that window with `netto ≤ SINK_THRESHOLD
= −0.3 m/s`. We take the bottom `SINK_TOP_FRAC = 0.33` by netto
(most negative first) — the symmetric counterpart of the top-fraction
selection on positives, weeding out moderate sinks that lack a clear
"outside the column" signal.

Sink parcels project through the band stack with the **same
constant-W formula** as lift parcels — just with `W_p < 0`. Going
*up* from a sink's origin band is *backward in time* (the parcel was
higher earlier), going *down* is forward in time. The same death
horizon applies.

### 3. W(h), R(h) joint fit

For every band B that has a core, and every alive parcel (lift or
sink) projected to that band, we have a data point:

```
(h_B, ρ_p, W_p)   where ρ_p = distance from projection to band core
```

We fit 5 parameters per thermal:

```
W(h) = W₀ + W₁·δ + W₂·δ²        δ = h − h_mid
R(h) = R₀ + R₁·δ
pred(h, ρ) = W(h) · exp(−ρ² / R(h)²)
```

The cost is asymmetric:

- **Lift parcels** (W_p > 0): least-squares residual `(pred − W_p)²`.
  Strong-near-core parcels anchor `W(h)`; weak-far-from-core
  parcels push `R(h)` outward.
- **Sink parcels** (W_p < 0): one-sided penalty
  `max(0, pred − SINK_EPS)²` with `SINK_EPS = 0.3 m/s`. If the
  predicted lift at the sink's projected position is below ε, the
  sink imposes no constraint. If it's above, the fit must reduce
  W or R to satisfy.

Bounds: `R(h) ∈ [R_FIT_MIN = 50, R_FIT_MAX = 500]` clipped at each
band, `R₁ ≥ 0` enforced (the column may widen with altitude but cannot
narrow — a soft physics prior).

Solver: Gauss-Newton with Levenberg-Marquardt damping, up to 25
iterations. The 5×5 normal-equation system is solved by partial-pivot
Gauss elimination. The fit takes < 1 ms per thermal in practice.


## Why the constant-W projection works here

The projection assumes parcels rise at a fixed `W` indefinitely
until they die at the horizon. In reality parcels decelerate as they
cool. We accept this as a simplification because:

- The death horizon (T_MAX_S = 90s) is short enough that the
  deceleration error is small for typical lift rates.
- The fit is robust to per-parcel projection error — many parcels'
  evidence is aggregated, and the W(h) quadratic absorbs systematic
  altitude-dependent bias rather than requiring per-parcel physics.
- The sink-parcel constraint is symmetric: any constant-W projection
  error affects sinks and lifts the same way.

The key thing this projection captures correctly is the wind
shear: a parcel released at low altitude with strong lift advects
horizontally by the *cumulative* wind across the bands it traverses,
not by a constant wind. This is what makes the predicted core line
follow the column's vertical track as the wind shears across
altitude.


## Validation results

Driver: `scripts/thermal-validate.mjs`. Dataset: 80 thermals × ~13
pilots across 11 competition events.

Three passes:
1. Cross-pilot lift correlation: B's model evaluated at A's position
   vs A's actual climb.
2. Core-position accuracy: B's predicted core vs nearest top-5%
   high-lift fix from *other* pilots (leave-one-out, 20%
   global-pool-floor filter).
3. Self-fit residual (diagnostic only — gameable).

Where parband stands among the 7 active models:

| Metric | parband | Best | Best-model |
| --- | --- | --- | --- |
| Pooled Pearson r | 0.405 | 0.405 | tied with atik |
| Pooled RMS residual | **1.52 m/s** | 1.52 | parband |
| Per-thermal median r | **0.418** | 0.418 | parband |
| Per-thermal max r | 0.871 | 0.883 | parcel |
| frac(r > 0.5) | 35.4% | 39.2% | pkfit |
| Core-distance pooledMean | 205 m | 202 m | parcel |
| Core-distance pthMedian | 122 m | 110 m | pkfit |
| Self-fit RMS | 0.648 | 0.000 | naive (trivial) |

parband leads or ties for first on three of the four lift-correlation
metrics, is in the top three on core-position metrics, and produces
visually plausible per-band cylinders (validated subjectively).


## Constants and where they came from

| Constant | Value | Source |
| --- | --- | --- |
| `BAND_HEIGHT_M` | 25 | Matches the existing renderer band height |
| `BAND_PAD` | 5 | Empirical — 125 m above/below data range is enough for visualization continuity |
| `W_MIN` | 0.3 | Same as other parcel-based models |
| `TOP_FRAC` | 0.33 | Swept (0.15–1.0) on core_pthMed; minimum around 0.45–0.75; 0.33 chosen for stability |
| `TOP_MIN` | 3 | Floor count when N · TOP_FRAC < 3 |
| `T_MAX_S` | 90 | Swept (60–120); 90 best balance of visualization reach and validation residual |
| `SINK_THRESHOLD` | −0.3 | One sink-signal noise floor |
| `SINK_TOP_FRAC` | 0.33 | Mirror of TOP_FRAC |
| `SINK_MIN` | 3 | Floor count |
| `SINK_WINDOW` | 60 | ±60 fixes (~1 minute) around segment for sink-parcel candidates |
| `SINK_EPS` | 0.3 | Allowed predicted lift at sink positions before penalty |
| `R_FIT_MIN`, `R_FIT_MAX` | 50, 500 | Hard bounds; broad enough not to bind in practice |
| `FIT_MAX_ITERS` | 25 | LM typically converges in ~10 iterations |
| `FIT_LM_INIT` | 1e-3 | Initial Levenberg-Marquardt damping |


## Known limitations

- **Constant-W per parcel** ignores actual parcel deceleration with
  altitude. Mitigated by death horizon and aggregated fit.
- **Per-thermal R** (one R₀, one R₁) cannot capture column shape
  changes more complex than linear-with-altitude.
- **Sink-parcel coverage** depends on having clear sinks before/after
  the thermal entry/exit. Thermals near cloud base or on cluttered
  days where pilot goes thermal-to-thermal without straight glides
  may have sparse sink data, allowing R to drift larger.
- **Multi-core thermals**: a thermal cluster with two distinct columns
  may have band cores that wander between them as the pilot moves.
  Not a model failure — it reflects ambiguous evidence — but worth
  flagging.
- **Self-fit RMS is gameable** by tiny core offset + W rescaling.
  Used only as a sanity check, not for ranking.


## Design conversations leading here

Sequence of insights from iterating with the visualization, in
chronological order:

1. Models that put the core at the pilot's position fit lift perfectly
   but tell us nothing about the column. The validation harness
   excludes self-fit specifically to penalize this.
2. Single-pilot models can't put the predicted core off the pilot's
   trajectory unless the predicted positions use information from
   somewhere other than the pilot's track. Forward-projection by wind
   accomplishes that without needing multi-pilot data.
3. The first parcel-tracer model used original positions in air-frame
   for the centroid; that mathematically equals the same as the
   simpler Lagrangian centroid. Switching to projected ground
   positions (each parcel's drift = wind × Δt_cross) was what finally
   let the predicted core diverge from the pilot's track.
4. A weighted average of all projected parcels gets pulled by the
   sample-count bias of mid-strength parcels. Top-fraction selection
   eliminates that, similar to the agrad altitude-density correction.
5. Time-only windows confuse two different constraints — projection
   reliability and freshness. Separating them (T_MAX horizon for
   reliability, T_FRESH for arrival-time alignment) recovered
   worst-case while keeping best-case gains.
6. Per-band wind interpolation captures altitude shear that single-
   wind-per-parcel projection ignores. Visualization improved
   immediately when this was switched on.
7. W and R fitting was the last piece. The realization that *sink*
   fixes constrain the upper bound on R (since the Gaussian must
   predict near-zero where we observed strong sink) finally gave a
   bounded, physically defensible W(h)/R(h) fit.
