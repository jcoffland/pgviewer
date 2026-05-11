<script>
import uPlot from 'uplot'
import 'uplot/dist/uPlot.min.css'
import {currentLang} from '../i18n/index.js'


// Metrics tab: one tab combining thermals, glides and dives. Five
// columns: global stats | unified list (sorted by start time, labeled
// T1/G1/D1) | per-item info | per-item time-series chart | hover info.
// The chart's hover-cursor drives the 3D pilot dot via the `hover`
// emit, same as the legacy thermals chart.
//
// The selected metric is identified by the (kind, idx) pair carried in
// `selected.metricKind` + `selected[kind]` on the parent. Clicking a
// row updates both. The 3D layers continue to read selected.thermal /
// selected.glide / selected.dive independently so each layer's white
// highlight tracks the most-recently-selected item of its kind, even
// when the active highlight shown in this list is of a different kind.
export default {
  props: {
    flights:      {type: Array, required: true},
    selectedId:   {default: null},
    hoverTime:    {type: Number, default: null},
    active:       Boolean,
    selected:     {type: Object, required: true},
    // Active thermal-model name. Not used directly by the computeds —
    // referenced in `thermals()` so Vue's reactivity invalidates the
    // computed when the model changes. Track objects are markRaw, so
    // re-aliasing track.coreStrength etc. in App.vue's applyThermalModel
    // is invisible to Vue's tracker; this prop is the explicit signal.
    thermalModel: {type: String, default: ''},
  },

  emits: ['hover', 'fly-to', 'update:selected'],

  data() {
    return {
      plot: null, ro: null,
      hoverIdx: null,
      chartData: null,
    }
  },

  computed: {
    lang() {return currentLang.value},

    selectedFlight() {
      if (this.selectedId == null) return null
      return this.flights.find(f => f.id == this.selectedId) || null
    },

    // Per-thermal summary used for both the row label and the info box.
    thermals() {
      // Touch this.thermalModel so Vue re-runs this computed when the
      // active model changes. Track objects are markRaw, so re-aliasing
      // track.coreStrength etc. is invisible to Vue's tracker.
      this.thermalModel
      const f = this.selectedFlight
      if (!f) return []
      const t = f.track
      if (!t.thermals || !t.thermals.length) return []
      const out = new Array(t.thermals.length)
      for (let s = 0; s < t.thermals.length; s++) {
        const [a, b] = t.thermals[s]
        const dt   = t.t[b] - t.t[a]
        const dz   = t.ele[b] - t.ele[a]
        let wSum = 0, rSum = 0, dSum = 0, n = 0
        let wMax = -Infinity
        for (let i = a; i <= b; i++) {
          const W = t.coreStrength ? t.coreStrength[i] : NaN
          const R = t.coreRadius   ? t.coreRadius[i]   : NaN
          const cx = t.coreX ? t.coreX[i] : NaN
          const cy = t.coreY ? t.coreY[i] : NaN
          if (!Number.isFinite(W)) continue
          wSum += W; if (wMax < W) wMax = W
          if (Number.isFinite(R))  rSum   += R
          if (Number.isFinite(cx) && Number.isFinite(cy))
            dSum += Math.hypot(cx, cy)
          n++
        }
        out[s] = {
          kind: 'thermal', index: s, a, b,
          eleA:     t.ele[a], eleB: t.ele[b],
          dt, dz,
          avgClimb: dt ? dz / dt : 0,
          wMean:    n ? wSum / n : NaN,
          wMax:     wMax == -Infinity ? NaN : wMax,
          rMean:    n ? rSum / n : NaN,
          dMean:    n ? dSum / n : NaN,
        }
      }
      return out
    },

    glides() {
      const f = this.selectedFlight
      if (!f) return []
      const t = f.track
      if (!t.glides || !t.glides.length) return []
      const out = new Array(t.glides.length)
      for (let s = 0; s < t.glides.length; s++) {
        const [a, b] = t.glides[s]
        const dt   = t.t[b]   - t.t[a]
        const dz   = t.ele[b] - t.ele[a]
        const dist = t.coord(a).distanceTo(t.coord(b))
        const ld   = dz < 0 ? -dist / dz : Infinity
        const speed = dt ? 3.6 * dist / dt : 0
        out[s] = {
          kind: 'glide', index: s, a, b,
          eleA: t.ele[a], eleB: t.ele[b],
          dt, dz, dist, ld, speed,
        }
      }
      return out
    },

    dives() {
      const f = this.selectedFlight
      if (!f) return []
      const t = f.track
      if (!t.dives || !t.dives.length) return []
      const out = new Array(t.dives.length)
      for (let s = 0; s < t.dives.length; s++) {
        const [a, b] = t.dives[s]
        const dt   = t.t[b]   - t.t[a]
        const dz   = t.ele[b] - t.ele[a]
        const dist = t.coord(a).distanceTo(t.coord(b))
        const sink  = dt ? dz / dt : 0
        const speed = dt ? 3.6 * dist / dt : 0
        out[s] = {
          kind: 'dive', index: s, a, b,
          eleA: t.ele[a], eleB: t.ele[b],
          dt, dz, dist, sink, speed,
        }
      }
      return out
    },

    // Unified list: all metrics sorted by start time (track index `a`).
    // Each row carries kind+index so the parent can route fly-to and
    // selection back to the correct per-kind state.
    rows() {
      const all = [...this.thermals, ...this.glides, ...this.dives]
      all.sort((p, q) => p.a - q.a)
      return all
    },

    // Track-level summary across all kinds.
    globalStats() {
      const ts = this.thermals
      const gs = this.glides
      const ds = this.dives
      let gainT = 0, bestAvgClimb = 0
      for (const t of ts) {
        if (0 < t.dz) gainT += t.dz
        if (Number.isFinite(t.avgClimb) && bestAvgClimb < t.avgClimb)
          bestAvgClimb = t.avgClimb
      }
      let glideDist = 0, bestLd = 0
      for (const g of gs) {
        glideDist += g.dist
        if (Number.isFinite(g.ld) && bestLd < g.ld) bestLd = g.ld
      }
      let diveDrop = 0, maxSink = 0
      for (const d of ds) {
        diveDrop += -d.dz
        if (d.sink < maxSink) maxSink = d.sink
      }
      return {
        thermalCount: ts.length, glideCount: gs.length, diveCount: ds.length,
        gainT, bestAvgClimb, glideDist, bestLd, diveDrop, maxSink,
      }
    },

    // Currently active row in the unified list — driven by
    // selected.metricKind plus the per-kind index. Returns null when
    // no metric is selected (metricKind == null), in which case the
    // chart and item-info column show empty state and "Show only
    // selected" doesn't restrict 3D visibility.
    activeRow() {
      const k = this.selected.metricKind
      if (!k) return null
      const i = this.selected[k]
      return this.rows.find(r => r.kind == k && r.index == i) || null
    },

    // Series defs for the per-item chart, keyed by row kind. Each
    // entry is a list of {key, label, color, scale, unit, tip}.
    seriesDefs() {
      const k = this.activeRow ? this.activeRow.kind : 'thermal'
      if (k == 'thermal') return [
        {key: 'netto', label: this.$t('Therm Vel'), color: '#ec5', scale: 'y',  unit: 'm/s',
         tip: this.$t('tip.series.netto')},
        {key: 'w',     label: this.$t('Strength'),  color: '#e55', scale: 'y',  unit: 'm/s',
         tip: this.$t('tip.series.w')},
        {key: 'r',     label: this.$t('Radius'),    color: '#5b8', scale: 'y2', unit: 'm',
         tip: this.$t('tip.series.r')},
        {key: 'dist',  label: this.$t('Core dist'), color: '#a8e', scale: 'y2', unit: 'm',
         tip: this.$t('tip.series.coreDist')},
        {key: 'wind',  label: this.$t('Wind'),      color: '#0bd', scale: 'y',  unit: 'm/s',
         tip: this.$t('tip.series.wind')},
      ]
      // Glides / dives share the same shape: speed + climb.
      return [
        {key: 'speed', label: this.$t('Speed'), color: '#7ac', scale: 'y2', unit: 'km/h',
         tip: this.$t('tip.series.speed')},
        {key: 'climb', label: this.$t('Climb'), color: '#ec5', scale: 'y',  unit: 'm/s',
         tip: this.$t('tip.series.climb')},
      ]
    },

    // Per-series formatted value at hoverIdx, '—' when no hover.
    hoverValues() {
      const out = {}
      const i  = this.hoverIdx
      const cd = this.chartData
      if (i == null || !cd) {
        for (const s of this.seriesDefs) out[s.key] = '—'
        return out
      }
      this.seriesDefs.forEach((s, k) => {
        const v = cd[k + 1][i]
        if (s.key == 'wind') {
          const f = this.selectedFlight
          const t = f && f.track
          const idx = this.activeRow ? this.activeRow.a + i : -1
          const wx = t && t.windX ? t.windX[idx] : NaN
          const wy = t && t.windY ? t.windY[idx] : NaN
          if (Number.isFinite(wx) && Number.isFinite(wy))
            out[s.key] = `${Math.hypot(wx, wy).toFixed(1)} m/s @ ${this.windDir(wx, wy)}`
          else out[s.key] = '—'
          return
        }
        if (v == null || !Number.isFinite(v)) out[s.key] = '—'
        else if (s.unit == 'm' || s.unit == 'km/h')
          out[s.key] = `${Math.round(v)} ${s.unit}`
        else
          out[s.key] = `${v.toFixed(2)} ${s.unit}`
      })
      return out
    },
  },

  mounted() {
    this.ro = new ResizeObserver(() => this.layout())
    if (this.$refs.container) this.ro.observe(this.$refs.container)
    this.build()
  },

  beforeUnmount() {
    if (this.ro) this.ro.disconnect()
    if (this.plot) this.plot.destroy()
  },

  watch: {
    flights:      'onFlightsChanged',
    selectedId:   'onFlightsChanged',
    selected:     {handler: 'onSelectedChanged', deep: true},
    lang:         'rebuild',
    active(v)     {if (v) this.rebuild()},
    thermalModel: 'rebuild',
  },

  methods: {
    setSelected(kind, idx) {
      const next = {...this.selected, [kind]: idx, metricKind: kind}
      this.$emit('update:selected', next)
    },

    onSelectedChanged() {
      this.rebuild()
      this.$nextTick(() => {
        const r = this.activeRow
        if (!r) return
        const el = this.$refs.rows && this.$refs.rows.find(
          e => e && e.dataset.kind == r.kind && +e.dataset.idx == r.index)
        if (el) el.scrollIntoView({block: 'nearest'})
      })
    },

    onFlightsChanged() {
      // Clamp per-kind indices when the flight changes underneath us.
      // Don't auto-set metricKind — selection is user-driven; the
      // default state has nothing selected.
      const next = {...this.selected}
      if (this.thermals.length <= next.thermal) next.thermal = 0
      if (this.glides.length   <= next.glide)   next.glide   = 0
      if (this.dives.length    <= next.dive)    next.dive    = 0
      // If the active metric kind has no items in the new flight,
      // clear the active selection so the unified list doesn't
      // highlight a non-existent row.
      if (next.metricKind && !this[next.metricKind + 's'].length)
        next.metricKind = null
      this.$emit('update:selected', next)
      this.rebuild()
    },

    // Move selection by `delta` (±1) through the unified rows list
    // with wraparound, then fly to the new item. First press when
    // nothing is selected (metricKind == null) lands on row 0
    // regardless of direction; subsequent presses step from there.
    step(delta) {
      const rows = this.rows
      const n    = rows.length
      if (!n) return
      let next
      if (!this.selected.metricKind) next = rows[0]
      else {
        const i    = rows.findIndex(
          r => r.kind == this.selected.metricKind &&
               r.index == this.selected[this.selected.metricKind])
        const cur0 = i < 0 ? 0 : i
        next = rows[((cur0 + delta) % n + n) % n]
      }
      if (!next) return
      this.setSelected(next.kind, next.index)
      this.$emit('fly-to', {kind: next.kind, idx: next.index})
    },

    onRowClick(r) {
      // Toggle: clicking the active row deselects (showOnlySelected
      // mode falls back to "show all"). Clicking any other row
      // selects it and flies to it.
      const active = this.activeRow
      if (active && active.kind == r.kind && active.index == r.index) {
        this.$emit('update:selected', {...this.selected, metricKind: null})
        return
      }
      this.setSelected(r.kind, r.index)
      this.$emit('fly-to', {kind: r.kind, idx: r.index})
    },

    rowLabel(r) {
      const prefix = r.kind == 'thermal' ? 'T' : r.kind == 'glide' ? 'G' : 'D'
      return prefix + (r.index + 1)
    },

    // Right-hand columns of each row in the unified list. Values vary
    // by kind; the layout is always two right-aligned cells.
    rowCol1(r) {
      if (r.kind == 'thermal') return '+' + Math.round(r.dz) + 'm'
      if (r.kind == 'glide')   return (r.dist / 1000).toFixed(1) + 'km'
      return Math.round(-r.dz) + 'm'
    },

    rowCol2(r) {
      if (r.kind == 'thermal') return r.avgClimb.toFixed(1) + 'm/s'
      if (r.kind == 'glide')   return this.fmtLd(r.ld) + ':1'
      return r.sink.toFixed(1) + 'm/s'
    },

    // Native-title tooltip for a list row: brief description of what
    // the row represents plus a key for the two right-hand cells.
    rowTooltip(r) {
      const dur = this.fmtSec(r.dt)
      if (r.kind == 'thermal')
        return this.$t('Thermal') + ' ' + (r.index + 1) + ' — '
          + this.$t('metric.thermalDesc') + '.\n'
          + this.$t('Duration') + ': ' + dur + '\n'
          + this.$t('Gain') + ': +' + Math.round(r.dz) + ' m\n'
          + this.$t('Avg climb') + ': ' + r.avgClimb.toFixed(2) + ' m/s'
      if (r.kind == 'glide')
        return this.$t('Glide') + ' ' + (r.index + 1) + ' — '
          + this.$t('metric.glideDesc') + '.\n'
          + this.$t('Duration') + ': ' + dur + '\n'
          + this.$t('Distance') + ': ' + (r.dist / 1000).toFixed(2) + ' km\n'
          + this.$t('L/D') + ': ' + this.fmtLd(r.ld) + ':1\n'
          + this.$t('Speed') + ': ' + r.speed.toFixed(0) + ' km/h'
      return this.$t('Dive') + ' ' + (r.index + 1) + ' — '
        + this.$t('metric.diveDesc') + '.\n'
        + this.$t('Duration') + ': ' + dur + '\n'
        + this.$t('Drop') + ': ' + Math.round(-r.dz) + ' m\n'
        + this.$t('Sink rate') + ': ' + r.sink.toFixed(1) + ' m/s\n'
        + this.$t('Speed') + ': ' + r.speed.toFixed(0) + ' km/h'
    },

    fmtSec(s) {
      const m  = Math.floor(s / 60)
      const ss = String(Math.round(s - m * 60)).padStart(2, '0')
      return `${m}:${ss}`
    },

    fmtLd(ld) {
      if (!Number.isFinite(ld) || ld <= 0) return '\u221e'
      return ld.toFixed(1)
    },

    // Format wind vector (east, north components in m/s) as the
    // meteorological "from" direction in degrees east of north.
    windDir(wx, wy) {
      const fromDeg = (Math.atan2(-wx, -wy) * 180 / Math.PI + 360) % 360
      return `${Math.round(fromDeg)}\u00b0`
    },

    rebuild() {
      this.$nextTick(() => {
        if (this.ro && this.$refs.container) this.ro.observe(this.$refs.container)
        this.build()
      })
    },

    build() {
      if (this.plot) {this.plot.destroy(); this.plot = null}
      this.chartData = null
      this.hoverIdx  = null
      const r = this.activeRow
      if (!r) return
      const f = this.selectedFlight
      if (!f) return
      const t = f.track
      const a = r.a, b = r.b
      const m = b - a + 1
      const x = new Array(m)
      for (let k = 0; k < m; k++) x[k] = t.t[a + k]

      let data
      if (r.kind == 'thermal') {
        const netto = new Array(m)
        const wArr  = new Array(m), rArr  = new Array(m)
        const dArr  = new Array(m)
        const windArr = new Array(m)
        for (let k = 0; k < m; k++) {
          const i  = a + k
          const W  = t.coreStrength ? t.coreStrength[i] : NaN
          const R  = t.coreRadius   ? t.coreRadius[i]   : NaN
          const cx = t.coreX ? t.coreX[i] : NaN
          const cy = t.coreY ? t.coreY[i] : NaN
          const re = t.coreResid ? t.coreResid[i] : NaN
          const wx = t.windX ? t.windX[i] : NaN
          const wy = t.windY ? t.windY[i] : NaN
          wArr[k]   = Number.isFinite(W) ? W : null
          rArr[k]   = Number.isFinite(R) ? R : null
          const dist = Number.isFinite(cx) && Number.isFinite(cy)
            ? Math.hypot(cx, cy) : null
          dArr[k]   = dist
          windArr[k] = Number.isFinite(wx) && Number.isFinite(wy)
            ? Math.hypot(wx, wy) : null
          if (Number.isFinite(W) && Number.isFinite(R) && dist != null
              && Number.isFinite(re)) {
            const pred = W * Math.exp(-(dist * dist) / (R * R))
            netto[k] = pred - re
          } else netto[k] = null
        }
        data = [x, netto, wArr, rArr, dArr, windArr]
      }
      else {
        // Glide / dive: speed (km/h) and climb (m/s).
        const speed = new Array(m), climb = new Array(m)
        for (let k = 0; k < m; k++) {
          const i = a + k
          speed[k] = Number.isFinite(t.speed[i]) ? t.speed[i] : null
          climb[k] = Number.isFinite(t.climb[i]) ? t.climb[i] : null
        }
        data = [x, speed, climb]
      }
      this.chartData = data

      const series = [
        {label: 'time'},
        ...this.seriesDefs.map(s => ({
          label:    s.label,
          stroke:   s.color,
          width:    1.3,
          scale:    s.scale,
          spanGaps: true,
          points:   {show: false},
        })),
      ]

      const {clientWidth, clientHeight} = this.$refs.container
      if (clientWidth <= 0 || clientHeight <= 0) return

      const fmtTick = ts => {
        const d  = new Date(ts * 1000)
        const hh = String(d.getUTCHours()).padStart(2, '0')
        const mm = String(d.getUTCMinutes()).padStart(2, '0')
        return `${hh}:${mm}`
      }

      const opts = {
        width:  clientWidth,
        height: clientHeight,
        scales: {x: {time: true}, y: {auto: true}, y2: {auto: true}},
        series,
        axes: [
          {stroke: '#888', grid: {stroke: '#333'},
            values: (u, splits) => splits.map(fmtTick), size: 28},
          {scale: 'y',  stroke: '#888', grid: {stroke: '#333'},
            label: this.$t('m/s')},
          {scale: 'y2', stroke: '#888', side: 1, grid: {show: false},
            label: r.kind == 'thermal' ? this.$t('m') : this.$t('km/h')},
        ],
        legend: {show: false},
        cursor: {
          drag:   {x: false, y: false},
          points: {show: true},
          x:      true,
          y:      false,
        },
        hooks: {
          setCursor: [
            u => {
              const i = u.cursor.idx
              this.hoverIdx = i
              if (i == null) return
              const fixT = t.t[a + i] - t.dayOffset
              this.$emit('hover', fixT)
            },
          ],
        },
      }
      this.plot = new uPlot(opts, data, this.$refs.container)
    },

    layout() {
      if (!this.plot || !this.$refs.container) return
      const {clientWidth, clientHeight} = this.$refs.container
      if (clientWidth <= 0 || clientHeight <= 0) return
      this.plot.setSize({width: clientWidth, height: clientHeight})
    },
  },
}
</script>


<template lang="pug">
.metrics-panel
  .empty(v-if='!selectedFlight') {{ $t('Select a track') }}
  .empty(v-else-if='!rows.length') {{ $t('No metrics detected') }}
  template(v-else)
    .list
      button.row(
        v-for='r in rows',
        :key='r.kind + r.index',
        ref='rows',
        :title='rowTooltip(r)',
        :data-kind='r.kind',
        :data-idx='r.index',
        :class='[r.kind, {active: activeRow && activeRow.kind == r.kind && activeRow.index == r.index}]',
        @click='onRowClick(r)')
        span.idx {{ rowLabel(r) }}
        span.c1 {{ rowCol1(r) }}
        span.c2 {{ rowCol2(r) }}
    .info.global(v-if='!activeRow')
      .info-row(:title='$t("tip.nThermals")')
        span.k.kind-thermal {{ $t('Thermals') }}
        span.v {{ globalStats.thermalCount }}
      .info-row(:title='$t("tip.totalGain")')
        span.k {{ $t('Total gain') }}
        span.v +{{ Math.round(globalStats.gainT) }} m
      .info-row(:title='$t("tip.bestClimb")')
        span.k {{ $t('Best avg. climb') }}
        span.v {{ globalStats.bestAvgClimb.toFixed(1) }} m/s
      .info-row(:title='$t("tip.nGlides")')
        span.k.kind-glide {{ $t('Glides') }}
        span.v {{ globalStats.glideCount }}
      .info-row(:title='$t("tip.totalGlideDist")')
        span.k {{ $t('Glide dist') }}
        span.v {{ (globalStats.glideDist / 1000).toFixed(1) }} km
      .info-row(:title='$t("tip.bestGlide")')
        span.k {{ $t('Best glide') }}
        span.v {{ fmtLd(globalStats.bestLd) }}:1
      .info-row(:title='$t("tip.nDives")')
        span.k.kind-dive {{ $t('Dives') }}
        span.v {{ globalStats.diveCount }}
      .info-row(:title='$t("tip.totalDrop")')
        span.k {{ $t('Total drop') }}
        span.v -{{ Math.round(globalStats.diveDrop) }} m
      .info-row(:title='$t("tip.bestDive")')
        span.k {{ $t('Best dive') }}
        span.v {{ globalStats.maxSink.toFixed(1) }} m/s
    .info.item(v-else-if='activeRow.kind == "thermal"')
      .info-title {{ $t('Thermal') }} {{ activeRow.index + 1 }}
      .info-row(:title='$t("tip.altThStart")')
        span.k {{ $t('Bottom') }}
        span.v {{ Math.round(activeRow.eleA) }} m
      .info-row(:title='$t("tip.altThEnd")')
        span.k {{ $t('Top') }}
        span.v {{ Math.round(activeRow.eleB) }} m
      .info-row(:title='$t("tip.altGain")')
        span.k {{ $t('Gain') }}
        span.v {{ Math.round(activeRow.dz) }} m
      .info-row(:title='$t("tip.thermalTime")')
        span.k {{ $t('Duration') }}
        span.v {{ fmtSec(activeRow.dt) }}
      .info-row(:title='$t("tip.thermalAvg")')
        span.k {{ $t('Avg climb') }}
        span.v {{ activeRow.avgClimb.toFixed(2) }} m/s
      .info-row(:title='$t("tip.avgStrength")')
        span.k {{ $t('Mean Strength') }}
        span.v {{ Number.isFinite(activeRow.wMean) ? activeRow.wMean.toFixed(2) + ' m/s' : '—' }}
      .info-row(:title='$t("tip.peakStrength")')
        span.k {{ $t('Peak Strength') }}
        span.v {{ Number.isFinite(activeRow.wMax) ? activeRow.wMax.toFixed(2) + ' m/s' : '—' }}
      .info-row(:title='$t("tip.avgRadius")')
        span.k {{ $t('Mean Radius') }}
        span.v {{ Number.isFinite(activeRow.rMean) ? Math.round(activeRow.rMean) + ' m' : '—' }}
      .info-row(:title='$t("tip.avgCoreDist")')
        span.k {{ $t('Mean Core dist') }}
        span.v {{ Number.isFinite(activeRow.dMean) ? Math.round(activeRow.dMean) + ' m' : '—' }}
    .info.item(v-else-if='activeRow && activeRow.kind == "glide"')
      .info-title {{ $t('Glide') }} {{ activeRow.index + 1 }}
      .info-row(:title='$t("tip.altGlideStart")')
        span.k {{ $t('Start') }}
        span.v {{ Math.round(activeRow.eleA) }} m
      .info-row(:title='$t("tip.altGlideEnd")')
        span.k {{ $t('End') }}
        span.v {{ Math.round(activeRow.eleB) }} m
      .info-row(:title='$t("tip.altLost")')
        span.k {{ $t('Drop') }}
        span.v {{ Math.round(-activeRow.dz) }} m
      .info-row(:title='$t("tip.straightDist")')
        span.k {{ $t('Distance') }}
        span.v {{ (activeRow.dist / 1000).toFixed(2) }} km
      .info-row(:title='$t("tip.glideTime")')
        span.k {{ $t('Duration') }}
        span.v {{ fmtSec(activeRow.dt) }}
      .info-row(:title='$t("tip.glideRatio")')
        span.k {{ $t('L/D') }}
        span.v {{ fmtLd(activeRow.ld) }}:1
      .info-row(:title='$t("tip.avgSpeed")')
        span.k {{ $t('Speed') }}
        span.v {{ activeRow.speed.toFixed(0) }} km/h
    .info.item(v-else-if='activeRow && activeRow.kind == "dive"')
      .info-title {{ $t('Dive') }} {{ activeRow.index + 1 }}
      .info-row(:title='$t("tip.altDiveStart")')
        span.k {{ $t('Start') }}
        span.v {{ Math.round(activeRow.eleA) }} m
      .info-row(:title='$t("tip.altDiveEnd")')
        span.k {{ $t('End') }}
        span.v {{ Math.round(activeRow.eleB) }} m
      .info-row(:title='$t("tip.altLost")')
        span.k {{ $t('Drop') }}
        span.v {{ Math.round(-activeRow.dz) }} m
      .info-row(:title='$t("tip.diveTime")')
        span.k {{ $t('Duration') }}
        span.v {{ fmtSec(activeRow.dt) }}
      .info-row(:title='$t("tip.avgVert")')
        span.k {{ $t('Sink rate') }}
        span.v {{ activeRow.sink.toFixed(1) }} m/s
      .info-row(:title='$t("tip.avgSpeed")')
        span.k {{ $t('Speed') }}
        span.v {{ activeRow.speed.toFixed(0) }} km/h
    .chart-wrap
      .container(ref='container')
    .legend
      template(v-if='activeRow')
        .legend-row(v-for='s in seriesDefs', :key='s.key', :title='s.tip')
          span.swatch(:style='{background: s.color}')
          span.k {{ s.label }}
          span.v {{ hoverValues[s.key] }}
</template>


<style lang="stylus">
.metrics-panel
  display flex
  flex 1
  min-width 0
  min-height 0
  background #1a1a1a

  .empty
    margin auto
    color #555
    font-size 12px

  .info
    flex 0 0 auto
    width 14em
    border-right 1px solid #333
    background #1a1a1a
    padding 6px 8px
    display flex
    flex-direction column
    gap 2px
    font-size 12px

    .info-title
      color #ccc
      text-transform uppercase
      letter-spacing 0.5px
      font-size 12px
      font-weight 600
      margin-bottom 2px

    .info-row
      display flex
      gap 12px
      white-space nowrap

      .k
        color #888

        &.kind-thermal
          color #ff8080
          font-weight 600

        &.kind-glide
          color #80e080
          font-weight 600

        &.kind-dive
          color #8080ff
          font-weight 600

      .v
        margin-left auto
        text-align right
        font-variant-numeric tabular-nums

  .list
    width 11em
    flex 0 0 auto
    border-right 1px solid #333
    background #1a1a1a
    overflow-y auto
    display flex
    flex-direction column
    scrollbar-width thin
    scrollbar-color #444 transparent

    &::-webkit-scrollbar
      width 6px

    &::-webkit-scrollbar-thumb
      background #444
      border-radius 3px

    &::-webkit-scrollbar-track
      background transparent

    .row
      background transparent
      border none
      border-radius 0
      border-bottom 1px solid #232323
      padding 4px 8px
      font-size 12px
      color #ccc
      cursor pointer
      white-space nowrap
      font-variant-numeric tabular-nums
      display grid
      grid-template-columns 2.4em 1fr 1fr
      gap 6px
      align-items baseline

      &:focus
        outline none

      &:focus-visible
        outline 1px solid #4af
        outline-offset -1px

      .idx
        color #888

      &.thermal .idx
        color #ff8080

      &.glide .idx
        color #80e080

      &.dive .idx
        color #8080ff

      .c1, .c2
        text-align right

      &:hover
        background #222

      &.active
        background #2a3a4a
        color #eee

  .chart-wrap
    flex 1
    position relative
    // Reserve enough room for uPlot to lay out cleanly. When the
    // panel is narrower than this, the secondary columns (info /
    // legend) are hidden by the media queries below so the chart
    // still has space.
    min-width 200px
    border-right 1px solid #333

    .container
      position absolute
      inset 0

  .legend
    flex 0 0 auto
    width 13em
    background #1a1a1a
    padding 6px 8px
    display flex
    flex-direction column
    gap 2px
    font-size 12px

    .legend-row
      display flex
      align-items center
      gap 8px
      white-space nowrap

      .swatch
        flex 0 0 auto
        width 10px
        height 10px
        border-radius 2px

      .k
        color #aaa

      .v
        margin-left auto
        text-align right
        font-variant-numeric tabular-nums
        color #ddd

// Responsive: at mobile widths, drop the chart and legend together.
// A 200-px-wide chart with no legend is barely legible, while the
// per-item info box still carries the metric's key stats. The other
// bottom-panel tabs (Route, Task, Altitude) lay out fine on narrow
// screens and don't need this treatment.
@media (max-width: 768px)
  .metrics-panel
    .chart-wrap, .legend
      display none

    // Let the info box take the freed horizontal space, scrolling
    // when it has more rows than fit (e.g. the global stats block).
    .info
      flex 1
      overflow-y auto
</style>
