// flow — per-altitude-band parcel projection core estimator. The
// production "lift flows up through wind-sheared air" model.
//
// For each in-thermal fix with W > W_MIN we register a parcel at its
// origin altitude band. Every parcel is propagated up and down the
// entire band stack, with its position advected at each band step by
// THAT band's wind (not the origin fix's wind). Time spent in each
// band is BAND_HEIGHT/W, so a strong-lift parcel traverses a band
// quickly and accumulates little drift per band, while a weak parcel
// lingers and drifts more. The per-band core is the COM of the top
// TOP_FRAC of parcels (by W) projected into that band. Each output
// fix takes the core of the band containing its altitude.
//
// Why per-band wind: the existing WindStore smooths wind across both
// altitude and time, so wind at different altitudes can differ
// genuinely (shear). Single-fix-wind parcel projection ignores this;
// per-band propagation accumulates the shear across the bands the
// parcel traverses.

import {ThermalModel} from './thermalModel.js'


const BAND_HEIGHT_M = 25
const BAND_PAD      = 5             // extra bands above/below data range
const W_MIN         = 0.3
const TOP_FRAC      = +((typeof process != 'undefined' && process.env &&
                         process.env.FLOW_TOP_FRAC) || 0.33)
const TOP_MIN       = 3
const T_MAX_S       = +((typeof process != 'undefined' && process.env &&
                         process.env.FLOW_T_MAX) || 90)
const R_FIXED       = 300

// W(h)/R(h) fit constants. The fit uses lift parcels as least-squares
// targets and sink parcels as one-sided penalties (penalising predicted
// lift above SINK_EPS at sink positions). Sinks are NOT cut by
// magnitude — every fix with netto < 0 in the extended window
// contributes — but each sink's penalty is weighted by |netto|, so
// strong sinks dominate while weak transition-zone fixes contribute
// proportionally to their magnitude.
const SINK_WINDOW    = 60           // ± fixes around segment to gather sink parcels
const SINK_EPS       = 0.3          // m/s; predicted lift above this at a sink position is penalised
const R_FIT_MIN      = 50
const R_FIT_MAX      = 500
const P_MIN          = 1.0          // super-Gaussian shape: exp(-(ρ/R)^p)
const P_MAX          = 1.0          // pinned at p=1 (exponential) — data prefers this over Gaussian
const FIT_MAX_ITERS  = 25
const FIT_LM_INIT    = 1e-3

const MIN_FIXES      = 4
const R_EARTH        = 6371000

// One-line per-segment diagnostic. Default ON in the browser (visible in
// dev tools console when loading a track), default OFF in Node so the
// validator output stays clean. Override via FLOW_DIAG=1 or by setting
// globalThis.PGVIEW_FLOW_DIAG.
const DIAG_ON = (() => {
  if (typeof globalThis?.PGVIEW_FLOW_DIAG != 'undefined')
    return !!globalThis.PGVIEW_FLOW_DIAG
  if (typeof process != 'undefined' && process.env)
    return !!process.env.FLOW_DIAG
  return typeof window != 'undefined'
})()


export class FlowModel extends ThermalModel {
  static modelName = 'flow'

  estimate() {
    const track  = this.track
    const fields = ThermalModel.emptyFields(this.n)
    if (!track.thermals || !track.windX) {
      ThermalModel.writeFields(track, fields)
      return
    }
    const {coreX, coreY, coreStrength, coreRadius, coreVar, coreResid} = fields
    for (let s = 0; s < track.thermals.length; s++) {
      const seg = track.thermals[s]
      this.runSegment(seg[0], seg[1], s,
                      coreX, coreY, coreStrength, coreRadius, coreVar, coreResid)
    }
    ThermalModel.writeFields(track, fields)
  }

  runSegment(a, b, segIdx,
             coreX, coreY, coreStrength, coreRadius, coreVar, coreResid) {
    const [a2, b2] = this.trimToWind(a, b)
    if (a2 == null) return
    const m = b2 - a2 + 1
    if (m < MIN_FIXES) return

    const track = this.track
    const cosLat0 = this.cosLat0
    const lat = track.lat, lon = track.lon, ele = track.ele, climb = track.climb
    const wx  = track.windX, wy  = track.windY
    const sink = FlowModel.SINK_CONST

    // Segment-relative ground-frame positions and netto climb per fix.
    const px = new Float64Array(m)
    const py = new Float64Array(m)
    const netto = new Float64Array(m)
    const lat_a = lat[a2], lon_a = lon[a2]
    for (let k = 0; k < m; k++) {
      px[k] = (lon[a2 + k] - lon_a) * cosLat0 * R_EARTH
      py[k] = (lat[a2 + k] - lat_a)             * R_EARTH
      const c = climb[a2 + k]
      netto[k] = Number.isFinite(c) ? c + sink : 0
    }

    // ── 1. Define the band stack ─────────────────────────────────────
    let zMin = Infinity, zMax = -Infinity
    for (let k = 0; k < m; k++) {
      const z = ele[a2 + k]
      if (!Number.isFinite(z)) continue
      if (z < zMin) zMin = z
      if (zMax < z) zMax = z
    }
    if (!Number.isFinite(zMin)) return

    const baseZ = zMin - BAND_PAD * BAND_HEIGHT_M
    const topZ  = zMax + BAND_PAD * BAND_HEIGHT_M
    const nBands = Math.ceil((topZ - baseZ) / BAND_HEIGHT_M) + 1
    const bandOf = z => {
      const b = Math.floor((z - baseZ) / BAND_HEIGHT_M)
      return b < 0 ? 0 : b >= nBands ? nBands - 1 : b
    }

    // ── 2. Per-band wind via altitude interpolation of fix winds ─────
    // Use the WindStore-smoothed wind values that are already a per-fix
    // (alt, t) smooth — at each band's mid-alt we just look up the
    // interpolated wind across the altitude-sorted fix list, falling
    // back to the boundary values outside the observed altitude range.
    const altWind = []
    for (let k = 0; k < m; k++) {
      const z   = ele[a2 + k]
      const wxi = wx[a2 + k]
      const wyi = wy[a2 + k]
      if (!Number.isFinite(z) || !Number.isFinite(wxi) || !Number.isFinite(wyi))
        continue
      altWind.push({z, wx: wxi, wy: wyi})
    }
    if (altWind.length == 0) return
    altWind.sort((p, q) => p.z - q.z)

    const bandWindX = new Float64Array(nBands)
    const bandWindY = new Float64Array(nBands)
    for (let bIdx = 0; bIdx < nBands; bIdx++) {
      const z = baseZ + (bIdx + 0.5) * BAND_HEIGHT_M
      if (z <= altWind[0].z) {
        bandWindX[bIdx] = altWind[0].wx
        bandWindY[bIdx] = altWind[0].wy
      } else if (altWind[altWind.length - 1].z <= z) {
        bandWindX[bIdx] = altWind[altWind.length - 1].wx
        bandWindY[bIdx] = altWind[altWind.length - 1].wy
      } else {
        let lo = 0, hi = altWind.length - 1
        while (hi - lo > 1) {
          const mid = (lo + hi) >> 1
          if (altWind[mid].z <= z) lo = mid; else hi = mid
        }
        const f = (z - altWind[lo].z) / (altWind[hi].z - altWind[lo].z)
        bandWindX[bIdx] = altWind[lo].wx * (1 - f) + altWind[hi].wx * f
        bandWindY[bIdx] = altWind[lo].wy * (1 - f) + altWind[hi].wy * f
      }
    }

    // Cumulative band wind sums for O(1) drift lookups:
    //   cumWindX[i] = sum of bandWindX[0..i-1]
    // Drift from band B0 up to band B (B > B0) is
    //   (cumWindX[B+1] - cumWindX[B0+1]) * H / W_p
    // Drift down (B < B0) is the negative of the corresponding sum.
    const cumWindX = new Float64Array(nBands + 1)
    const cumWindY = new Float64Array(nBands + 1)
    for (let bIdx = 0; bIdx < nBands; bIdx++) {
      cumWindX[bIdx + 1] = cumWindX[bIdx] + bandWindX[bIdx]
      cumWindY[bIdx + 1] = cumWindY[bIdx] + bandWindY[bIdx]
    }

    // ── 3. Collect parcels (origin band, x, y, W) ────────────────────
    const parcelB = [], parcelX = [], parcelY = [], parcelW = []
    for (let k = 0; k < m; k++) {
      const Wk = netto[k]
      if (!(Wk > W_MIN)) continue
      const z = ele[a2 + k]
      if (!Number.isFinite(z)) continue
      parcelB.push(bandOf(z))
      parcelX.push(px[k])
      parcelY.push(py[k])
      parcelW.push(Wk)
    }
    const P = parcelW.length
    if (P < TOP_MIN) return

    // ── 4. & 5. Per-band core via top-5% COM of projected parcels ────
    const bandCoreX = new Float64Array(nBands)
    const bandCoreY = new Float64Array(nBands)
    const bandCoreOK = new Uint8Array(nBands)

    // Reusable per-band work buffers.
    const projX = new Float64Array(P)
    const projY = new Float64Array(P)

    // Linear falloff: full weight at origin band, smoothly to zero at
    // T_MAX_S. Smooth fade replaces a hard discard cliff so the COM
    // doesn't jump when a parcel crosses the death threshold.
    const aliveWt = new Float64Array(P)

    for (let bIdx = 0; bIdx < nBands; bIdx++) {
      const alive = []
      for (let p = 0; p < P; p++) {
        const B0 = parcelB[p], W_p = parcelW[p]
        const dBands = bIdx - B0
        const dt = Math.abs(dBands) * BAND_HEIGHT_M / W_p
        const wt = 1 - dt / T_MAX_S
        if (wt <= 0) continue
        const H_over_W = BAND_HEIGHT_M / W_p
        let dx, dy
        if (bIdx > B0) {
          dx = (cumWindX[bIdx + 1] - cumWindX[B0 + 1]) * H_over_W
          dy = (cumWindY[bIdx + 1] - cumWindY[B0 + 1]) * H_over_W
        } else if (bIdx < B0) {
          dx = -(cumWindX[B0] - cumWindX[bIdx]) * H_over_W
          dy = -(cumWindY[B0] - cumWindY[bIdx]) * H_over_W
        } else {
          dx = 0; dy = 0
        }
        projX[p] = parcelX[p] + dx
        projY[p] = parcelY[p] + dy
        aliveWt[p] = wt
        alive.push(p)
      }
      if (alive.length < TOP_MIN) continue

      // Top fraction by W (TOP_FRAC, with TOP_MIN floor), among alive
      // parcels. Lift-weighted COM within that group: weight is
      // parcelW · aliveWt, so strong parcels dominate the position and
      // parcels approaching death contribute less.
      alive.sort((a, b) => parcelW[b] - parcelW[a])
      const target = Math.max(TOP_MIN, Math.ceil(alive.length * TOP_FRAC))
      const take = Math.min(target, alive.length)
      let sumW = 0, sumX = 0, sumY = 0
      for (let s = 0; s < take; s++) {
        const p = alive[s]
        const w = parcelW[p] * aliveWt[p]
        sumW += w
        sumX += w * projX[p]
        sumY += w * projY[p]
      }
      if (sumW <= 0) continue
      bandCoreX[bIdx] = sumX / sumW
      bandCoreY[bIdx] = sumY / sumW
      bandCoreOK[bIdx] = 1
    }

    // ── 6. Collect sink parcels from extended window ─────────────────
    // Sinks live just outside the thermal segment (before entry and after
    // exit). They project into the band stack via the same constant-W
    // mechanics as lift parcels — going UP from origin is backward in
    // time for a sink (parcel was higher earlier). No magnitude cut: any
    // fix with netto < 0 contributes; the fit weights each by |netto|
    // so strong sinks dominate.
    const sinkB = [], sinkX = [], sinkY = [], sinkW = []
    {
      const aSink = Math.max(0, a2 - SINK_WINDOW)
      const bSink = Math.min(track.lat.length - 1, b2 + SINK_WINDOW)
      for (let i = aSink; i <= bSink; i++) {
        if (i >= a2 && i <= b2) continue            // in-segment fixes are lifts
        const c = climb[i]
        if (!Number.isFinite(c)) continue
        const nett = c + sink
        if (nett >= 0) continue                     // not a sink
        const z = ele[i]
        if (!Number.isFinite(z)) continue
        sinkB.push(bandOf(z))
        sinkX.push((lon[i] - lon_a) * cosLat0 * R_EARTH)
        sinkY.push((lat[i] - lat_a)             * R_EARTH)
        sinkW.push(nett)                            // negative
      }
    }

    // ── 7. Build data points for the W(h)/R(h) fit ───────────────────
    // For each band that has a core, walk every parcel (lift + sink) and
    // compute its projected (ρ, h_band, W_obs) at that band — but only
    // if it survives the death horizon. Lift parcels contribute as
    // least-squares targets; sink parcels contribute as one-sided
    // penalties capping predicted lift at their projected position.
    let hSum = 0, hCount = 0
    for (let bIdx = 0; bIdx < nBands; bIdx++) {
      if (bandCoreOK[bIdx]) {
        hSum += baseZ + (bIdx + 0.5) * BAND_HEIGHT_M
        hCount++
      }
    }
    if (hCount == 0) return
    const h_mid = hSum / hCount

    const liftBandH = [], liftRho2 = [], liftW = [], liftWt = []   // liftWt = W
    const sinkBandH = [], sinkRho2 = [], sinkWt = []      // sinkWt = |netto|
    const projectParcel = (origB, W_p, origX, origY, bIdx) => {
      const dBands = bIdx - origB
      const dt = Math.abs(dBands) * BAND_HEIGHT_M / Math.abs(W_p)
      if (dt >= T_MAX_S) return null
      const H_over_W = BAND_HEIGHT_M / W_p           // signed
      let pX, pY
      if (bIdx > origB) {
        pX = origX + (cumWindX[bIdx + 1] - cumWindX[origB + 1]) * H_over_W
        pY = origY + (cumWindY[bIdx + 1] - cumWindY[origB + 1]) * H_over_W
      } else if (bIdx < origB) {
        pX = origX - (cumWindX[origB] - cumWindX[bIdx]) * H_over_W
        pY = origY - (cumWindY[origB] - cumWindY[bIdx]) * H_over_W
      } else {
        pX = origX; pY = origY
      }
      return {pX, pY}
    }
    for (let bIdx = 0; bIdx < nBands; bIdx++) {
      if (!bandCoreOK[bIdx]) continue
      const xc = bandCoreX[bIdx], yc = bandCoreY[bIdx]
      const h_b = baseZ + (bIdx + 0.5) * BAND_HEIGHT_M
      for (let p = 0; p < P; p++) {
        const proj = projectParcel(parcelB[p], parcelW[p], parcelX[p], parcelY[p], bIdx)
        if (!proj) continue
        const dpx = proj.pX - xc, dpy = proj.pY - yc
        liftBandH.push(h_b)
        liftRho2.push(dpx * dpx + dpy * dpy)
        liftW   .push(parcelW[p])
        liftWt  .push(1)                              // uniform — no cut
      }
      for (let s = 0; s < sinkB.length; s++) {
        const proj = projectParcel(sinkB[s], sinkW[s], sinkX[s], sinkY[s], bIdx)
        if (!proj) continue
        const dpx = proj.pX - xc, dpy = proj.pY - yc
        sinkBandH.push(h_b)
        sinkRho2.push(dpx * dpx + dpy * dpy)
        sinkWt.push(Math.abs(sinkW[s]))               // weight by |netto|
      }
    }

    // ── 8. Six-parameter Gauss-Newton/LM fit for W(h), R(h), p ───────
    // Super-Gaussian profile: pred(ρ) = W·exp(-(ρ/R)^p). p=2 is the
    // standard Gaussian; p<2 has fatter tails, p>2 flatter top.
    // Initial values: W0 from median of strong lifts; W1=W2=R1=0;
    // R0=200; p=2 (Gaussian).
    let W0 = 3, W1 = 0, W2 = 0, R0 = 200, R1 = 0, p = 1
    if (liftW.length) {
      const tmp = liftW.slice().sort((a, b) => a - b)
      const top = tmp.slice(Math.floor(tmp.length * 0.66))
      if (top.length)
        W0 = top[top.length >> 1]
    }
    const fit = this.fitWharingtonWRp(
      liftBandH, liftRho2, liftW, liftWt,
      sinkBandH, sinkRho2, sinkWt,
      h_mid, W0, W1, W2, R0, R1, p)
    if (fit) {
      W0 = fit.W0; W1 = fit.W1; W2 = fit.W2
      R0 = fit.R0; R1 = fit.R1
      p  = fit.p
    }

    // ── 9. Map per-fix output using fitted W(h) and R(h) ─────────────
    for (let k = 0; k < m; k++) {
      const z = ele[a2 + k]
      if (!Number.isFinite(z)) continue
      const bIdx = bandOf(z)
      if (!bandCoreOK[bIdx]) continue
      const xc = bandCoreX[bIdx]
      const yc = bandCoreY[bIdx]
      const dx = xc - px[k]
      const dy = yc - py[k]

      const δ = z - h_mid
      let W_h = W0 + W1 * δ + W2 * δ * δ
      if (W_h < 0.1) W_h = 0.1
      let R_h = R0 + R1 * δ
      if (R_h < R_FIT_MIN) R_h = R_FIT_MIN
      if (R_h > R_FIT_MAX) R_h = R_FIT_MAX
      const ρ2k = dx * dx + dy * dy
      const u_k = ρ2k > 0 ? Math.pow(ρ2k / (R_h * R_h), p * 0.5) : 0
      const e   = Math.exp(-u_k)

      const i = a2 + k
      coreStrength[i] = W_h
      coreRadius[i]   = R_h
      coreX[i]        = dx
      coreY[i]        = dy
      coreVar[i]      = 1
      coreResid[i]    = W_h * e - netto[k]
    }

    // ── Per-segment diagnostic (one line, greppable) ─────────────────
    // Helps identify thermals where the W(h)/R(h) fit lands somewhere
    // surprising. Default ON in browser. Set globalThis.PGVIEW_PARBAND_DIAG
    // = false in dev tools console to disable.
    if (DIAG_ON) {
      const zLo = baseZ + BAND_PAD * BAND_HEIGHT_M
      const zHi = baseZ + (nBands - BAND_PAD) * BAND_HEIGHT_M
      const computeR = z => {
        let r = R0 + R1 * (z - h_mid)
        if (r < R_FIT_MIN) r = R_FIT_MIN
        if (r > R_FIT_MAX) r = R_FIT_MAX
        return r
      }
      const Rbot = computeR(zLo).toFixed(0)
      const Rtop = computeR(zHi).toFixed(0)
      const Wbot = (W0 + W1 * (zLo - h_mid) + W2 * (zLo - h_mid) ** 2).toFixed(2)
      const Wtop = (W0 + W1 * (zHi - h_mid) + W2 * (zHi - h_mid) ** 2).toFixed(2)
      const t0 = new Date((track.t[a2]     | 0) * 1000).toISOString().slice(11, 19)
      const t1 = new Date((track.t[b2]     | 0) * 1000).toISOString().slice(11, 19)
      // eslint-disable-next-line no-console
      console.log(
        `[flow] T${segIdx + 1} ` +
        `t=[${t0}..${t1}] z=[${zLo.toFixed(0)}..${zHi.toFixed(0)}]m ` +
        `nLift=${liftBandH.length} nSink=${sinkBandH.length} ` +
        `W₀=${W0.toFixed(2)} W₁=${W1.toFixed(4)} W₂=${W2.toFixed(6)} ` +
        `R₀=${R0.toFixed(0)} R₁=${R1.toFixed(3)} p=${p.toFixed(2)} ` +
        `W@bot=${Wbot} W@top=${Wtop} ` +
        `R@bot=${Rbot} R@top=${Rtop} ` +
        `iters=${fit ? fit.iters : '—'} ` +
        `cost=${fit ? fit.cost.toFixed(2) : '—'}`)
    }
  }

  // Gauss-Newton + Levenberg-Marquardt for the 6-parameter fit
  //   W(h) = W0 + W1·δ + W2·δ²     R(h) = R0 + R1·δ      δ = h − h_mid
  //   pred(h, ρ) = W(h) · exp(−(ρ/R(h))^p)
  // p = 2 is the standard Gaussian; lower p has fatter tails (more
  // exponential-like); higher p has flatter top + sharper edge.
  // Lift data: least-squares residual `pred − W_obs`.
  // Sink data: one-sided penalty `max(0, pred − SINK_EPS)`.
  // Bounds: R(h) clipped to [R_FIT_MIN, R_FIT_MAX] at each band,
  // p clipped to [P_MIN, P_MAX], R1 ≥ 0.
  fitWharingtonWRp(
    liftBandH, liftRho2, liftW, liftWt,
    sinkBandH, sinkRho2, sinkWt,
    h_mid, W0_init, W1_init, W2_init, R0_init, R1_init, p_init) {
    let W0 = W0_init, W1 = W1_init, W2 = W2_init
    let R0 = R0_init, R1 = R1_init
    let p  = p_init
    let λ = FIT_LM_INIT

    const Nlift = liftBandH.length, Nsink = sinkBandH.length
    if (Nlift < 6) return null

    // Compute total cost at current params.
    const cost = (W0, W1, W2, R0, R1, p) => {
      const halfP = p * 0.5
      let C = 0
      for (let i = 0; i < Nlift; i++) {
        const δ = liftBandH[i] - h_mid
        const W = W0 + W1 * δ + W2 * δ * δ
        let R = R0 + R1 * δ
        if (R < R_FIT_MIN) R = R_FIT_MIN
        if (R > R_FIT_MAX) R = R_FIT_MAX
        const ρ2 = liftRho2[i]
        const u  = ρ2 > 0 ? Math.pow(ρ2 / (R * R), halfP) : 0
        const pred = W * Math.exp(-u)
        const r = pred - liftW[i]
        C += liftWt[i] * r * r
      }
      for (let i = 0; i < Nsink; i++) {
        const δ = sinkBandH[i] - h_mid
        const W = W0 + W1 * δ + W2 * δ * δ
        let R = R0 + R1 * δ
        if (R < R_FIT_MIN) R = R_FIT_MIN
        if (R > R_FIT_MAX) R = R_FIT_MAX
        const ρ2 = sinkRho2[i]
        const u  = ρ2 > 0 ? Math.pow(ρ2 / (R * R), halfP) : 0
        const pred = W * Math.exp(-u)
        const excess = pred - SINK_EPS
        if (excess > 0) C += sinkWt[i] * excess * excess
      }
      return C
    }

    let curCost = cost(W0, W1, W2, R0, R1, p)
    if (!Number.isFinite(curCost)) return null

    for (let iter = 0; iter < FIT_MAX_ITERS; iter++) {
      // Build normal equations J^T·J (6×6) and J^T·r (6×1) over all data.
      const N00 = new Float64Array(36)
      const Nr  = new Float64Array(6)
      const addRow = (j0, j1, j2, j3, j4, j5, r) => {
        const j = [j0, j1, j2, j3, j4, j5]
        for (let a = 0; a < 6; a++) {
          Nr[a] -= j[a] * r
          for (let b = 0; b < 6; b++) N00[a * 6 + b] += j[a] * j[b]
        }
      }
      const pClipped = p <= P_MIN || p >= P_MAX
      const halfP    = p * 0.5
      // ∂pred/∂R = pred · p · u / R   (where u = (ρ/R)^p)
      // ∂pred/∂p = -pred · u · 0.5 · ln(ρ²/R²)
      for (let i = 0; i < Nlift; i++) {
        const δ = liftBandH[i] - h_mid
        const W = W0 + W1 * δ + W2 * δ * δ
        let R = R0 + R1 * δ
        const R_in = R
        if (R < R_FIT_MIN) R = R_FIT_MIN
        if (R > R_FIT_MAX) R = R_FIT_MAX
        const ρ2 = liftRho2[i]
        const u  = ρ2 > 0 ? Math.pow(ρ2 / (R * R), halfP) : 0
        const expTerm = Math.exp(-u)
        const pred = W * expTerm
        const r = pred - liftW[i]
        const Rclipped = R_in <= R_FIT_MIN || R_in >= R_FIT_MAX
        const dPred_dR = (Rclipped || ρ2 <= 0) ? 0 : pred * p * u / R
        const dPred_dp = (pClipped || ρ2 <= 0)
                         ? 0
                         : -pred * u * 0.5 * Math.log(ρ2 / (R * R))
        const lw = Math.sqrt(liftWt[i])
        addRow(expTerm * lw, δ * expTerm * lw, δ * δ * expTerm * lw,
               dPred_dR * lw, dPred_dR * δ * lw,
               dPred_dp * lw, r * lw)
      }
      for (let i = 0; i < Nsink; i++) {
        const δ = sinkBandH[i] - h_mid
        const W = W0 + W1 * δ + W2 * δ * δ
        let R = R0 + R1 * δ
        const R_in = R
        if (R < R_FIT_MIN) R = R_FIT_MIN
        if (R > R_FIT_MAX) R = R_FIT_MAX
        const ρ2 = sinkRho2[i]
        const u  = ρ2 > 0 ? Math.pow(ρ2 / (R * R), halfP) : 0
        const expTerm = Math.exp(-u)
        const pred = W * expTerm
        const excess = pred - SINK_EPS
        if (excess <= 0) continue
        const Rclipped = R_in <= R_FIT_MIN || R_in >= R_FIT_MAX
        const dPred_dR = (Rclipped || ρ2 <= 0) ? 0 : pred * p * u / R
        const dPred_dp = (pClipped || ρ2 <= 0)
                         ? 0
                         : -pred * u * 0.5 * Math.log(ρ2 / (R * R))
        const sw = Math.sqrt(sinkWt[i])
        addRow(expTerm * sw, δ * expTerm * sw, δ * δ * expTerm * sw,
               dPred_dR * sw, dPred_dR * δ * sw,
               dPred_dp * sw, excess * sw)
      }

      // LM damping on the diagonal.
      for (let a = 0; a < 6; a++) N00[a * 6 + a] += λ * (1 + N00[a * 6 + a])

      // Solve 6×6 system N00 · Δp = Nr via Gauss elimination.
      const M = new Float64Array(42)            // 6 rows × 7 cols
      for (let a = 0; a < 6; a++) {
        for (let b = 0; b < 6; b++) M[a * 7 + b] = N00[a * 6 + b]
        M[a * 7 + 6] = Nr[a]
      }
      let singular = false
      for (let r = 0; r < 6; r++) {
        let pr = r, pv = Math.abs(M[r * 7 + r])
        for (let k = r + 1; k < 6; k++) {
          const v = Math.abs(M[k * 7 + r])
          if (pv < v) {pv = v; pr = k}
        }
        if (pv < 1e-12) {singular = true; break}
        if (pr != r) {
          for (let c = 0; c < 7; c++) {
            const t = M[r * 7 + c]; M[r * 7 + c] = M[pr * 7 + c]; M[pr * 7 + c] = t
          }
        }
        const inv = 1 / M[r * 7 + r]
        for (let c = 0; c < 7; c++) M[r * 7 + c] *= inv
        for (let k = 0; k < 6; k++) {
          if (k == r) continue
          const f = M[k * 7 + r]
          if (f == 0) continue
          for (let c = 0; c < 7; c++) M[k * 7 + c] -= f * M[r * 7 + c]
        }
      }
      if (singular) {λ *= 10; continue}

      const dW0 = M[0 * 7 + 6]
      const dW1 = M[1 * 7 + 6]
      const dW2 = M[2 * 7 + 6]
      const dR0 = M[3 * 7 + 6]
      const dR1 = M[4 * 7 + 6]
      const dp  = M[5 * 7 + 6]

      // Tentative update; enforce R1 ≥ 0 and p ∈ [P_MIN, P_MAX].
      let nW0 = W0 + dW0, nW1 = W1 + dW1, nW2 = W2 + dW2
      let nR0 = R0 + dR0, nR1 = R1 + dR1
      let np  = p  + dp
      if (nR1 < 0) nR1 = 0
      if (np < P_MIN) np = P_MIN
      if (np > P_MAX) np = P_MAX
      const newCost = cost(nW0, nW1, nW2, nR0, nR1, np)
      if (Number.isFinite(newCost) && newCost < curCost) {
        W0 = nW0; W1 = nW1; W2 = nW2; R0 = nR0; R1 = nR1; p = np
        const rel = (curCost - newCost) / Math.max(curCost, 1e-9)
        curCost = newCost
        λ = Math.max(λ * 0.5, 1e-8)
        if (rel < 1e-4) return {W0, W1, W2, R0, R1, p, iters: iter + 1, cost: curCost}
      } else {
        λ *= 5
        if (λ > 1e9) return {W0, W1, W2, R0, R1, p, iters: iter + 1, cost: curCost}
      }
    }
    return {W0, W1, W2, R0, R1, p, iters: FIT_MAX_ITERS, cost: curCost}
  }
}
