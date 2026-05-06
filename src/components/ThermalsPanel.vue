<script>
import uPlot from 'uplot'
import 'uplot/dist/uPlot.min.css'
import {currentLang} from '../i18n/index.js'


// Thermals tab content. Three columns:
//   - thermal list (left, narrow, scrollable)
//   - per-thermal info panel (small fixed width)
//   - uPlot chart (remaining space) plotting per-fix data inside the
//     selected thermal versus seconds from thermal entry. Series:
//     raw climb, netto rate, EKF W, EKF R, |core| distance, residual.
//     R and |core| live on a second y-axis (meters); the rest share the
//     primary axis (m/s). All series toggleable via uPlot's legend.
export default {
  props: {
    flights:       {type: Array, required: true},
    selectedId:    {default: null},
    hoverTime:     {type: Number, default: null},
    active:        Boolean,
    selectedIndex: {type: Number, default: 0},
  },

  emits: ['hover', 'fly-to-thermal', 'select-thermal',
          'update:selectedIndex'],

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

    // Series colors, labels, scale assignment, and unit suffix. Drives
    // both the chart and the side info panel that lists current values.
    seriesDefs() {
      return [
        {key: 'climb', label: this.$t('Climb'),     color: '#7ac', scale: 'y',  unit: 'm/s',
         tip: 'Raw GPS-derived vertical speed of the aircraft (m/s)'},
        {key: 'netto', label: this.$t('Therm Vel'), color: '#ec5', scale: 'y',  unit: 'm/s',
         tip: "Air's vertical velocity at the pilot's location: climb + total-energy correction + paraglider polar sink (m/s)"},
        {key: 'w',     label: this.$t('Strength'),  color: '#e55', scale: 'y',  unit: 'm/s',
         tip: 'EKF estimate of thermal core strength (air vertical velocity at the core, m/s)'},
        {key: 'r',     label: this.$t('Radius'),    color: '#5b8', scale: 'y2', unit: 'm',
         tip: 'EKF estimate of thermal radius (Gaussian sigma, m)'},
        {key: 'dist',  label: this.$t('Core dist'), color: '#a8e', scale: 'y2', unit: 'm',
         tip: 'Distance from pilot to estimated core position (m)'},
        {key: 'resid', label: this.$t('Fit'),       color: '#888', scale: 'y',  unit: 'm/s',
         tip: 'Predicted Therm Vel minus observed. Indicates how well the Gaussian model fits at this fix (m/s)'},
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
      // chartData[0] is x; series start at index 1.
      this.seriesDefs.forEach((s, k) => {
        const v = cd[k + 1][i]
        if (v == null || !Number.isFinite(v)) out[s.key] = '—'
        else out[s.key] = `${s.unit == 'm' ? Math.round(v) : v.toFixed(2)} ${s.unit}`
      })
      return out
    },

    // Per-thermal summary used for the list rows and the info panel.
    thermals() {
      const f = this.selectedFlight
      if (!f) return []
      const t = f.track
      if (!t.thermals || !t.thermals.length) return []
      const out = new Array(t.thermals.length)
      for (let s = 0; s < t.thermals.length; s++) {
        const [a, b] = t.thermals[s]
        const dt   = t.t[b] - t.t[a]
        const dz   = t.ele[b] - t.ele[a]
        const eleA = t.ele[a]
        const eleB = t.ele[b]
        let wSum = 0, rSum = 0, dSum = 0, resSum = 0, n = 0
        let wMax = -Infinity
        for (let i = a; i <= b; i++) {
          const W = t.coreStrength ? t.coreStrength[i] : NaN
          const R = t.coreRadius   ? t.coreRadius[i]   : NaN
          const cx = t.coreX ? t.coreX[i] : NaN
          const cy = t.coreY ? t.coreY[i] : NaN
          const re = t.coreResid ? t.coreResid[i] : NaN
          if (!Number.isFinite(W)) continue
          wSum += W; if (wMax < W) wMax = W
          if (Number.isFinite(R))  rSum   += R
          if (Number.isFinite(cx) && Number.isFinite(cy))
            dSum += Math.hypot(cx, cy)
          if (Number.isFinite(re)) resSum += Math.abs(re)
          n++
        }
        out[s] = {
          index:    s,
          a, b,
          eleA, eleB,
          dt, dz,
          avgClimb: dt ? dz / dt : 0,
          wMean:    n ? wSum / n : NaN,
          wMax:     wMax == -Infinity ? NaN : wMax,
          rMean:    n ? rSum / n : NaN,
          dMean:    n ? dSum / n : NaN,
          residMed: n ? resSum / n : NaN,
        }
      }
      return out
    },

    selectedThermal() {
      return this.thermals[this.selectedIndex] || null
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
    flights:    'onFlightsChanged',
    selectedId: 'onFlightsChanged',
    selectedIndex(v) {
      this.rebuild()
      this.$emit('select-thermal', this.thermals[v] || null)
      this.$nextTick(() => {
        const row = this.$refs.rows && this.$refs.rows[v]
        if (row) row.scrollIntoView({block: 'nearest'})
      })
    },
    lang:       'rebuild',
    active(v) {if (v) this.rebuild()},
  },

  methods: {
    setSelected(i) {
      if (i != this.selectedIndex) this.$emit('update:selectedIndex', i)
    },

    onFlightsChanged() {
      if (!this.thermals.length) this.setSelected(0)
      else if (this.thermals.length <= this.selectedIndex) this.setSelected(0)
      this.rebuild()
      this.$emit('select-thermal',
                 this.thermals[this.selectedIndex] || null)
    },

    onRowClick(th) {
      this.setSelected(th.index)
      this.$emit('fly-to-thermal', {a: th.a, b: th.b})
    },

    fmtSec(s) {
      const m  = Math.floor(s / 60)
      const ss = String(Math.round(s - m * 60)).padStart(2, '0')
      return `${m}:${ss}`
    },

    rebuild() {
      // The chart-wrap container is conditionally rendered; wait for the
      // DOM to update before re-mounting uPlot.
      this.$nextTick(() => {
        if (this.ro && this.$refs.container) this.ro.observe(this.$refs.container)
        this.build()
      })
    },

    build() {
      if (this.plot) {this.plot.destroy(); this.plot = null}
      this.chartData = null
      this.hoverIdx  = null
      const th = this.selectedThermal
      if (!th) return
      const f  = this.selectedFlight
      if (!f)  return
      const t  = f.track
      const {a, b}  = th
      const m       = b - a + 1
      const x       = new Array(m)        // absolute Unix seconds
      const climb   = new Array(m)
      const netto   = new Array(m)
      const wArr    = new Array(m)
      const rArr    = new Array(m)
      const dArr    = new Array(m)
      const resArr  = new Array(m)
      for (let k = 0; k < m; k++) {
        const i  = a + k
        x[k]     = t.t[i]
        climb[k] = Number.isFinite(t.climb[i]) ? t.climb[i] : null
        const W  = t.coreStrength ? t.coreStrength[i] : NaN
        const R  = t.coreRadius   ? t.coreRadius[i]   : NaN
        const cx = t.coreX ? t.coreX[i] : NaN
        const cy = t.coreY ? t.coreY[i] : NaN
        const re = t.coreResid ? t.coreResid[i] : NaN
        wArr[k]   = Number.isFinite(W)  ? W : null
        rArr[k]   = Number.isFinite(R)  ? R : null
        const dist = Number.isFinite(cx) && Number.isFinite(cy)
          ? Math.hypot(cx, cy) : null
        dArr[k]   = dist
        resArr[k] = Number.isFinite(re) ? re : null
        // Reconstruct netto: resid = predicted - observed_netto
        // -> observed_netto = predicted - resid, where
        // predicted = W * exp(-(x^2+y^2)/R^2).
        if (Number.isFinite(W) && Number.isFinite(R) && dist != null
            && Number.isFinite(re)) {
          const pred = W * Math.exp(-(dist * dist) / (R * R))
          netto[k] = pred - re
        } else netto[k] = null
      }

      const data = [x, climb, netto, wArr, rArr, dArr, resArr]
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
          {
            stroke: '#888',
            grid:   {stroke: '#333'},
            values: (u, splits) => splits.map(fmtTick),
            size:   28,
          },
          {scale: 'y',  stroke: '#888', grid: {stroke: '#333'},
            label: this.$t('m/s')},
          {scale: 'y2', stroke: '#888', side: 1, grid: {show: false},
            label: this.$t('m')},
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
              const fixT = t.t[a + i] - f.track.dayOffset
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
.thermals-panel
  .empty(v-if='!selectedFlight') {{ $t('Select a flight') }}
  .empty(v-else-if='!thermals.length') {{ $t('No thermals detected') }}
  template(v-else)
    .list
      button.row(
        v-for='th in thermals',
        :key='th.index',
        ref='rows',
        :class='{active: th.index == selectedIndex}',
        @click='onRowClick(th)')
        span.idx T{{ th.index + 1 }}
        span.gain +{{ Math.round(th.dz) }}m
        span.rate {{ th.avgClimb.toFixed(1) }}m/s
    .info
      .info-row(:title='"Altitude at thermal entry"')
        span.k {{ $t('Bottom') }}
        span.v {{ Math.round(selectedThermal.eleA) }} m
      .info-row(:title='"Altitude at thermal exit"')
        span.k {{ $t('Top') }}
        span.v {{ Math.round(selectedThermal.eleB) }} m
      .info-row(:title='"Altitude gained in this thermal"')
        span.k {{ $t('Gain') }}
        span.v {{ Math.round(selectedThermal.dz) }} m
      .info-row(:title='"Time spent in this thermal (mm:ss)"')
        span.k {{ $t('Duration') }}
        span.v {{ fmtSec(selectedThermal.dt) }}
      .info-row(:title='"Total altitude gain divided by duration (ground-frame vertical speed)"')
        span.k {{ $t('Avg climb') }}
        span.v {{ selectedThermal.avgClimb.toFixed(2) }} m/s
      .info-row(:title='"Average EKF estimate of core strength (air vertical velocity at the core)"')
        span.k {{ $t('Mean Strength') }}
        span.v {{ Number.isFinite(selectedThermal.wMean) ? selectedThermal.wMean.toFixed(2) + ' m/s' : '—' }}
      .info-row(:title='"Highest EKF core strength reached during the thermal"')
        span.k {{ $t('Peak Strength') }}
        span.v {{ Number.isFinite(selectedThermal.wMax) ? selectedThermal.wMax.toFixed(2) + ' m/s' : '—' }}
      .info-row(:title='"Average estimated thermal radius (Gaussian sigma)"')
        span.k {{ $t('Mean Radius') }}
        span.v {{ Number.isFinite(selectedThermal.rMean) ? Math.round(selectedThermal.rMean) + ' m' : '—' }}
      .info-row(:title='"Average distance from pilot to estimated core. Lower means better centering."')
        span.k {{ $t('Mean Core dist') }}
        span.v {{ Number.isFinite(selectedThermal.dMean) ? Math.round(selectedThermal.dMean) + ' m' : '—' }}
      .info-row(:title='"Mean absolute model residual. <1 m/s is a good fit; >1.5 suggests the lift is not a clean Gaussian thermal."')
        span.k {{ $t('Fit') }}
        span.v {{ Number.isFinite(selectedThermal.residMed) ? selectedThermal.residMed.toFixed(2) + ' m/s' : '—' }}
    .legend
      .legend-row(v-for='s in seriesDefs', :key='s.key', :title='s.tip')
        span.swatch(:style='{background: s.color}')
        span.k {{ s.label }}
        span.v {{ hoverValues[s.key] }}
    .chart-wrap
      .container(ref='container')
</template>


<style lang="stylus">
.thermals-panel
  display flex
  flex 1
  min-width 0
  min-height 0

  .empty
    margin auto
    color #555
    font-size 12px

  .list
    width 11em
    flex-shrink 0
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
      grid-template-columns 2.2em 1fr 1fr
      gap 6px
      align-items baseline

      .idx
        color #888

      .gain
        text-align right

      .rate
        text-align right

      &:hover
        background #222

      &.active
        background #2a3a4a
        color #eee

  .info
    flex 0 0 auto
    width 15em
    border-right 1px solid #333
    background #1a1a1a
    padding 6px 8px
    display flex
    flex-direction column
    gap 2px
    font-size 12px

    .info-row
      display flex
      gap 12px
      white-space nowrap

      .k
        color #888

      .v
        margin-left auto
        text-align right
        font-variant-numeric tabular-nums

  .legend
    flex 0 0 auto
    width 13em
    border-right 1px solid #333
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

  .chart-wrap
    flex 1
    position relative
    min-width 0

    .container
      position absolute
      inset 0
</style>
