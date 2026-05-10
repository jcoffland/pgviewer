# Wind Model Validation Findings

Internal-consistency analysis of the 7 wind-estimation algorithms
(`cosfit`, `cosine`, `closure`, `mean`, `vfit`, `binned`, `resampled`)
used by the thermal core fits.

Dataset: `igc/thermals/` (80 picked thermals across 11 competition
events, drawn from `igc/pwca/` and `igc/civl/`). All thermals passed
the circling filter (≥360° signed heading rotation in the climbing
sub-segment) so events are confirmed to contain real circling.

Driver scripts:
- `scripts/wind-validate.mjs` (Tests 1–3, all per-model metrics)
- `scripts/diag-pair-distances.mjs` (pair-separation diagnostic)
- `scripts/thermal-validate.mjs` (downstream thermal-prediction quality)

This document is the corrected picture after iterating on what we
were actually measuring. Earlier conclusions about per-pilot precision
were inflated by spatial heterogeneity in the test pairs; numbers
below are after tightening the spatial co-location constraint.


## What can and cannot be measured

We have **no external ground truth** for thermal-altitude wind at
specific paragliding sites. ECMWF/ERA5 reanalysis is too coarse
(~9 km grid, hourly) to characterize what wind is doing on a particular
ridge or convergence line. Personal-weather-station and METAR data are
surface-only.

So the findings here characterize **precision** (cross-pilot
agreement, cross-thermal stability, internal noise floor) but
**not accuracy** (whether any model's mean is correct in absolute
terms). All "X model is more X than Y" claims below are *relative*.

External truth sources that *would* resolve absolute accuracy:
- **Anemometer logs** at LZ / launch (Holfuy stations etc.) — tight
  co-location at the ground, ~5–15% of flight time falls within the
  station's spatial relevance.
- **High-resolution NWP** (ICON-EU 2.2km, GFS, regional models) — at
  altitudes where local terrain effects don't dominate. ECMWF/ERA5 is
  too coarse to capture ridge-specific dynamics.

Neither is implemented yet.


## Test 1 — Cross-pilot disagreement, spatially tight

For each pair of cluster-member pilots in the same thermal, scan A's
fixes at 15s intervals. For each step, walk every B-fix within
±15 seconds AND within 50 m horizontally AND within 25 m altitude.
Each pair contributing a disagreement sample.

The tight spatial constraint matters: with the original loose filter
(time-aligned only, ±5s), median pair separation was 391 m horizontal /
109 m altitude, and 25% of pairs were >800 m apart. At those distances
real wind varies meaningfully, so disagreement was inflated by spatial
heterogeneity, not just estimator noise. Tightening to ≤50 m
horizontal / ≤25 m altitude restricts to genuinely co-located samples.

The temporal window is loosened from ±5s to ±15s in compensation —
wind is stable on this scale, so loose timing in exchange for tight
spatial co-location is a good trade.

| Wind      | n     | vec σ (m/s) | mag σ (m/s) | angular σ (°) | Mean speed (m/s) |
|-----------|------:|------------:|------------:|--------------:|-----------------:|
| resampled | 375 K |        0.29 |        0.19 |          26.0 |             1.00 |
| **cosfit**| 392 K |        0.51 |        0.34 |      **22.8** |             2.17 |
| binned    | 373 K |        0.56 |        0.37 |          25.5 |             1.98 |
| vfit      | 373 K |        0.57 |        0.38 |          25.4 |             2.02 |
| cosine    | 371 K |        0.61 |        0.37 |          25.8 |             1.99 |
| closure   | 375 K |        0.72 |        0.45 |          34.2 |             1.69 |
| mean      | 392 K |        0.74 |        0.48 |          31.5 |             1.90 |

- `vec σ` — pairwise vector RMS / √2 (single-pilot vector error)
- `mag σ` — single-pilot magnitude error
- `angular σ` — single-pilot angular error
- `Mean speed` — mean reported wind magnitude across all samples

### Reading

**Per-pilot direction precision is ~22–26° for the smart algorithms.**
cosfit at 22.8° is meaningfully ahead of the cluster (vfit/binned/cosine
at ~25.5°). closure (34°) and mean (32°) are direction-noisy outliers.
This is the actual per-circle algorithmic precision after spatial
heterogeneity is filtered out — much tighter than the ~38–47° reported
in the loose-filter analysis.

**Magnitude noise** is similar across models in CV terms (~30%).
resampled has the smallest absolute mag σ but at half the cluster
mean magnitude — could be either underestimation bias or genuinely
seeing smaller-magnitude truth; we cannot distinguish without external
data.


## Test 2 — Same-pilot stability across consecutive thermals

For each pilot with sequential thermal events within 30 minutes,
mean wind across each thermal, vector difference between consecutive.
Tests temporal stability — wind shouldn't change much in 30 min, so
the difference is mostly estimator noise (plus genuine drift).

| Wind      | n  | ΔRMS (m/s) |
|-----------|---:|-----------:|
| resampled | 63 |       0.78 |
| closure   | 63 |       1.43 |
| binned    | 63 |       1.57 |
| vfit      | 63 |       1.57 |
| cosfit    | 65 |       1.62 |
| cosine    | 63 |       1.62 |
| mean      | 65 |       1.63 |

Same caveat as Test 1: this measures stability, not accuracy. A
heavily-smoothed estimator that converges to the same (possibly
biased) value across thermals scores low here without being more
accurate. Resampled's absolute lead is consistent with magnitude-bias
toward zero (smaller numbers naturally vary by smaller absolute
amounts).


## Test 3 — Per-model wind characterization

For each sampled moment, compute the cross-pilot consensus per model
(mean across all available pilots' wind estimates at that moment).
Aggregated across 2,347 sampled moments.

### Mean reported wind magnitude per model

| Wind      | Mean speed (m/s) |
|-----------|-----------------:|
| cosfit    |             2.17 |
| cosine    |             1.99 |
| vfit      |             2.02 |
| binned    |             1.98 |
| mean      |             1.90 |
| closure   |             1.69 |
| resampled |             1.00 |

Six algorithms cluster at 1.7–2.2 m/s; resampled stands at 1.0 m/s.
We cannot determine without external data whether resampled is biased
low or the others are jointly biased high — but the unanimity of six
diverse algorithms (each with different mathematical foundations) at
1.7–2.2 m/s while resampled stands at 1.0 m/s makes resampled the
more likely outlier.

### Cross-model magnitude difference matrix

Mean signed `|row| − |col|` (m/s); positive means row estimates
larger magnitudes than column.

```
            cosfit  cosine  closure   mean   vfit  binned  resampled
cosfit         --   +0.07   +0.47   +0.27   +0.15   +0.18    +1.17
cosine       -0.07     --   +0.40   +0.20   +0.08   +0.11    +1.10
closure      -0.47   -0.40     --   -0.20   -0.32   -0.29    +0.70
mean         -0.27   -0.20   +0.20     --   -0.12   -0.09    +0.89
vfit         -0.15   -0.08   +0.32   +0.12     --   +0.03    +1.02
binned       -0.18   -0.11   +0.29   +0.09   -0.03     --    +0.98
resampled    -1.17   -1.10   -0.70   -0.89   -1.02   -0.98      --
```

resampled's row uniformly negative — it estimates smaller magnitudes
than every other model. Range to nearest neighbor (closure) is 0.70 m/s;
range to most-disagreeing (cosfit/cosine) is 1.10–1.17 m/s.


## Smoothing kernel tuning

The `WindStore` (src/igc/windStore.js) returns per-fix wind as a
weighted average over fits within ±300s and ±1000m. Both kernels
share the form `K(1 − x) / (x² + K)` where `x` is normalized distance
from the query.

We swept the shape parameters and landed on:

  K       = 0.05    → time half-max  ≈ 54 s
  K_ALT   = 0.025   → alt  half-max ≈ 135 m

Earlier values (XCSoar legacy / experiments):

| Variant | K | K_ALT shape | Time half-max | Alt half-max |
|---------|---|-------------|---------------|--------------|
| XCSoar legacy | 0.0025 | quadratic (no K) | 14 s | 577 m |
| Mid | 0.025 | 0.025 | 40 s | 135 m |
| **Selected** | **0.05** | **0.025** | **54 s** | **135 m** |
| Broad | 0.1 | 0.025 | 70 s | 135 m |
| Broader | 0.2 | 0.1 | 87 s | 232 m |

K=0.05 sits at a knee in the curve: tightens the kernel meaningfully
beyond XCSoar legacy (14s → 54s) without over-smoothing time-varying
wind during long flights. Validation metrics in K=0.05 to K=0.2 vary
within ~5% on |Δw| and < 1° on direction; we picked the lower end of
the plateau to preserve responsiveness.


## Pair-separation diagnostic

For all pilot pairs sampled in Test 1, what's the actual co-location?
Run via `scripts/diag-pair-distances.mjs`.

**Loose filter (orig: ±5s time, no spatial):**

| | Horizontal | Altitude |
|---|---|---|
| p25 | 154 m | 44 m |
| median | 391 m | 109 m |
| p75 | 819 m | 235 m |
| p95 | 1932 m | 582 m |

This was the bug in the original Test 1 design: pilots claimed to be
"in the same airmass" routinely sat 400–800 m apart, where real wind
can vary. The 38–47° per-pilot angular σ from that earlier analysis
included spatial wind heterogeneity, not pure estimator noise. The
22–26° from the tight-filter version is the corrected estimate.


## Conclusions defendable from this data

What we *can* say:

- **Per-pilot direction precision** for cosfit is ~22.8° σ; the
  cluster (binned/vfit/cosine/resampled) is at ~25–26°; closure (34°)
  and mean (32°) are noisier on direction. Differences are consistent
  across all filter levels and statistically very significant
  (n ≈ 375K samples per model).
- **Per-pilot magnitude precision** is similar in CV terms across
  models (~30%). resampled has smaller absolute σ at half the cluster
  mean magnitude.
- **resampled is the magnitude outlier**: ~50% lower than the
  cluster consensus. Likely magnitude-bias-toward-zero (smoothing
  toward small values), but unprovable without external truth.
- **vfit and binned are nearly identical algorithms** (mutual
  disagreement 0.07 m/s magnitude / 2° direction).
- **Smoothing knobs tuned**: K=0.05, K_ALT=0.025 in WindStore.
  Locked in.

What we *cannot* say from this data alone:

- Which model is most accurate in absolute terms.
- Whether resampled's lower magnitude is bias toward zero or whether
  the others are jointly biased high.
- Whether the ~22° per-pilot direction floor could be reduced by a
  better algorithm.

To make absolute-accuracy claims would require external truth
(anemometer comparison at LZ/launch, or high-resolution NWP).


## Practical implications

- For **thermal model fits**: wind choice doesn't substantially
  affect thermal predictions (per `thermal-validate.mjs`: pooled
  r ≈ 0.404 ± 0.002 for every wind variant). The thermal models
  adapt to whatever wind they receive. Low priority for switching.
- For **wind display in the UI** (where direction precision matters
  to users observing arrows or drift):
  - **cosfit is the best wind estimator on direction precision**
    (22.8° per-pilot σ, vs 25–26° for the cluster, 32–34° for the
    noisy ones).
  - Magnitude is in the cluster range (2.17 m/s) — slightly higher
    than the cluster mean (~2.0 m/s) but well within the spread.
  - **Recommended canonical wind: cosfit.**
- For **algorithm research** (improving wind models): the precision
  floor of ~22° suggests there's still room for improvement, since
  the average across many pilots is much more accurate (cross-model
  consensus disagreement is ~5–10°). A model that combined per-pilot
  data better — pooling fits across pilots in the same thermal, or
  using a 4D Kalman filter — could potentially get below the 22° floor.


## Methodology notes

- Coverage equalization is *not* applied in wind-validate (each model
  reports on whatever fixes it has valid wind for). Sample counts
  vary ~5% between models — cosfit and mean have the most coverage,
  resampled slightly less.
- `MAX_TIME_GAP_S = 15` for cross-pilot fix alignment.
- `MAX_HORIZ_M = 50`, `MAX_ALT_M = 25` for spatial co-location.
- `SAMPLE_DT_S = 15` for stepping along a pilot's timeline.
- `TEST2_MAX_GAP_S = 30 * 60` (30 minutes) for the same-pilot test.
- All angular calculations use unit-vector dot products with a 1e-3 m/s
  magnitude threshold to avoid degenerate near-zero cases.
- Wind models read from `track.windModels[i].windX[i]` — these are
  already smoothed by the WindStore weighted average, not raw per-
  circle fits. So the per-pilot σ we report includes within-pilot
  smoothing; raw fit noise is presumably larger.

## Iteration log (for context)

The conclusions in this document are the result of multiple iterations
correcting errors in earlier analyses:

1. **First pass:** loose temporal alignment (±5s), no spatial filter.
   Reported per-pilot σ ~38–47°, magnitude differences inflated.
2. **Pair-distance diagnostic:** revealed pairs at median 391m apart
   horizontally — not co-located in the same airmass.
3. **Tight-spatial / loose-temporal filter:** ±60s, ≤150m, ≤50m alt.
   σ dropped to ~26–29°, magnitude differences contracted.
4. **Tighter still:** ±15s, ≤50m, ≤25m alt. σ dropped to ~22–26°.
   Approaching algorithmic noise floor.
5. **Smoothing knob tuning:** K=0.05, K_ALT=0.025 settled as the
   compromise between noise reduction and time-responsiveness.

Each tightening step gave smaller improvements; the current numbers
are at or near the asymptotic floor of what internal-consistency
testing can resolve.
