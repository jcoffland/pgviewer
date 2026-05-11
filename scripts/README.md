# scripts/

Stand-alone Node tools for the project. Two kinds:

- **Validation** — manifest-driven harnesses that score wind and thermal models against real flight data.
- **Utilities** — data prep, ad-hoc per-flight introspection, scraping.

Everything runs as plain `node scripts/<file>.mjs`. Only `buildSites.mjs` has a wrapper (`npm run build:sites`).

---

## Validation suites

### Production rankings: `thermal-validate` and `wind-validate`

These are the two we run when deciding whether a model change is good. Both consume `igc/thermals/manifest.json` (see [Building the manifest](#building-the-manifest)) and parallelise across cores.

```bash
node scripts/thermal-validate.mjs
node scripts/wind-validate.mjs
```

Optional `--manifest <path>` to point at a different manifest.

**`thermal-validate`** runs every active thermal model (`flow cosfit`, `tgrad cosfit`, `whar cosfit` by default — i.e. the production set in `defaultThermalModels`). For each picked thermal in the manifest, it parses every participating pilot's snippet, then for each ordered pair (A, B) where B fitted a thermal model, it evaluates B's model at A's position and compares predicted lift to A's measured climb. Output: pooled Pearson r, RMS residuals by ρ-bucket, per-thermal r distribution, core-position accuracy, self-fit RMS.

**`wind-validate`** runs every kept wind model (`cosfit`, `vfit`, `mean`, `resampled` — the production model + the three diagnostic ones). The wind validator wires its own model factory list into `analyzeTrack`'s `pipelineOpts.windModels`, so even diagnostic models that the app skips at parse time get exercised here. Two independent precision tests:

1. **Cross-pilot disagreement** (within a thermal): two pilots in the same air mass must agree on the wind; their disagreement implies a single-pilot σ via `RMS / √2`. Reports `‖Δw‖` and angular σ.
2. **Same-pilot stability** (consecutive thermals within 30 min): the same pilot's mean wind from two close-in-time thermals should be close. Reports `Δ RMS` in m/s.

Plus a cross-model characterisation panel (mean magnitudes, pairwise bias, angular disagreement, per-model bias vs meta-consensus).

**Expected numbers** as of this commit, on the bundled 80-thermal manifest. Treat as ballparks for regression checks, not pinned constants — the dataset and manifest may evolve.

`thermal-validate`:

| metric | flow cosfit | tgrad cosfit | whar cosfit |
|---|---:|---:|---:|
| pooled r over all ρ | 0.424 | 0.416 | 0.419 |
| per-thermal median r | 0.42 | 0.41 | 0.37 |
| pooled r at ρ = 0–50m | 0.69 | 0.72 | 0.72 |
| RMS \|resid\| at ρ = 0–50m (m/s) | 0.77 | 0.66 | 0.67 |
| pooled r at ρ = 500–1000m | 0.12 | 0.09 | 0.12 |

`wind-validate`:

| metric | cosfit | vfit | mean | resampled |
|---|---:|---:|---:|---:|
| cross-pilot angular σ | 23° | 25° | 32° | — |
| cross-pilot RMS / √2 (m/s) | 0.34 | 0.38 | 0.48 | — |
| same-pilot ΔRMS (m/s) | 1.62 | 1.57 | 1.64 | 0.78 |
| bias vs meta-consensus (m/s) | +0.54 | +0.34 | +0.16 | −1.01 |

### Pair / single-flight validators

These consume one or more IGC paths directly (no manifest) and run smaller experiments.

```bash
node scripts/self-validate.mjs    <igc1> [igc2 …]
node scripts/cross-validate.mjs   [--r=N] [--window=N] <igc1> <igc2> [igc3 …]
node scripts/encounter-validate.mjs <igc1> <igc2> [igc3 …]
node scripts/roi-validate.mjs     <igc1> <igc2> [igc3 …]
```

| script | what it tests |
|---|---|
| `self-validate` | per-model lift-trajectory r and gradient-direction coherence against the *source* pilot's own measured climb — no cross-pilot. |
| `cross-validate` | pair-wise: walk B's fixes through A's thermal volume, score predicted-vs-actual. |
| `encounter-validate` | pair-wise: where A and B happen to be co-located in space + time, score transfer A→B and B→A. |
| `roi-validate` | confusion-matrix (TP/FP/FN/TN) of "rising in air mass" within a thermal-centered cylinder ROI. |

---

## Utilities

| script | purpose |
|---|---|
| `diag-thermal.mjs <igc> <N>` | dump info about thermal *N* (1-based, matches UI "T22") — fix range, alt, duration, climb stats, wind coverage, per-model core estimate at start/mid/end. |
| `extract-thermals.mjs` | build `igc/thermals/manifest.json` from competition IGCs (see below). |
| `encounter-count.mjs` | count A/B encounters across a flight set with various thresholds — used to scope `encounter-validate` runs. |
| `wind-vs-climb.mjs` | per-day correlation between mean wind and `r(climb, ‖wind‖)`. |
| `r-stats.mjs` | core-radius distribution across one or more IGCs. |
| `buildSites.mjs` | `npm run build:sites <xcontest-sites.json>` — regenerate `src/sites/{takeoffs,countries}.json`. |
| `scrape-pwca.py` | download competition IGC archives from scoring.pwca.org. |

---

## Building the manifest

The two production validators need `igc/thermals/manifest.json`. It points at per-pilot IGC snippets cut around shared-thermal events extracted from PWCA / CIVL archives.

```bash
# 1. Scrape archives (only when refreshing the dataset)
python3 scripts/scrape-pwca.py

# 2. Extract diverse thermals + write snippets + manifest
node scripts/extract-thermals.mjs               # default 80 thermals, seed=1
node scripts/extract-thermals.mjs --count 200   # more thermals
node scripts/extract-thermals.mjs --roots igc/pwca igc/civl --out custom.json
```

Manifest is committed; rerun only when you change the extraction parameters or add competition archives.

---

## Picking a different model set in validation

`analyzeTrack(parsed, filename, {windModels, thermalModels})` accepts factory-array overrides. Factories are `(track) => instance` for wind models and `(track) => {model, wind}` for thermal models. The app uses `defaultWindModels` (cosfit only) and `defaultThermalModels` (flow/tgrad/whar with cosfit wind) by default. `wind-validate` already overrides `windModels` to include every kept WindModel subclass.

Example for adding diagnostic thermal models in a validator:

```js
import {analyzeTrack, defaultThermalModels} from '../src/analysis/pipeline.js'
import {NaiveModel} from '../src/thermals/naive.js'
import {IdModel}    from '../src/thermals/id.js'

const track = analyzeTrack(parsed, name, {
  thermalModels: [
    ...defaultThermalModels,
    t => ({model: new NaiveModel(t), wind: 'cosfit'}),
    t => ({model: new IdModel(t),    wind: 'cosfit'}),
  ],
})
```
