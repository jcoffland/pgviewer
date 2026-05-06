<script>
import {currentLang} from '../i18n/index.js'


// Dives tab. Three columns:
//   - list of dive segments (left, scrollable)
//   - track-level dive stats (count, total descent, max sink rate)
//   - per-dive details for the selected row
export default {
  props: {
    flights:       {type: Array, required: true},
    selectedId:    {default: null},
    hoverTime:     {type: Number, default: null},
    active:        Boolean,
    selectedIndex: {type: Number, default: 0},
  },

  emits: ['fly-to', 'update:selectedIndex'],

  computed: {
    lang() {return currentLang.value},

    selectedFlight() {
      if (this.selectedId == null) return null
      return this.flights.find(f => f.id == this.selectedId) || null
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
        const dz   = t.ele[b] - t.ele[a]   // negative
        const dist = t.coord(a).distanceTo(t.coord(b))
        const sink  = dt ? dz / dt : 0      // m/s, negative
        const speed = dt ? 3.6 * dist / dt : 0  // km/h
        out[s] = {
          index: s,
          a, b,
          eleA:  t.ele[a],
          eleB:  t.ele[b],
          dt, dz, dist, sink, speed,
        }
      }
      return out
    },

    selectedDive() {
      return this.dives[this.selectedIndex] || null
    },

    diveStats() {
      const ds = this.dives
      if (!ds.length) return null
      let totalDrop = 0, totalTime = 0, maxSink = 0
      for (const d of ds) {
        totalDrop += -d.dz
        totalTime += d.dt
        if (d.sink < maxSink) maxSink = d.sink   // most negative
      }
      return {count: ds.length, totalDrop, totalTime, maxSink}
    },
  },

  watch: {
    flights:      'onFlightsChanged',
    selectedId:   'onFlightsChanged',
    selectedIndex(v) {
      this.$nextTick(() => {
        const row = this.$refs.rows && this.$refs.rows[v]
        if (row) row.scrollIntoView({block: 'nearest'})
      })
    },
  },

  methods: {
    setSelected(i) {
      if (i != this.selectedIndex) this.$emit('update:selectedIndex', i)
    },

    onFlightsChanged() {
      if (!this.dives.length) this.setSelected(0)
      else if (this.dives.length <= this.selectedIndex) this.setSelected(0)
    },

    onRowClick(d) {
      this.setSelected(d.index)
      this.$emit('fly-to', d.index)
    },

    fmtSec(s) {
      const m  = Math.floor(s / 60)
      const ss = String(Math.round(s - m * 60)).padStart(2, '0')
      return `${m}:${ss}`
    },
  },
}
</script>


<template lang="pug">
.dives-panel
  .empty(v-if='!selectedFlight') {{ $t('Select a flight') }}
  .empty(v-else-if='!dives.length') {{ $t('No dives detected') }}
  template(v-else)
    .info
      .info-title {{ $t('Track') }}
      .info-row(:title='"Number of dive segments"')
        span.k {{ $t('Count') }}
        span.v {{ diveStats.count }}
      .info-row(:title='"Sum of altitude lost across all dives"')
        span.k {{ $t('Total drop') }}
        span.v {{ Math.round(diveStats.totalDrop) }} m
      .info-row(:title='"Time spent diving"')
        span.k {{ $t('Total time') }}
        span.v {{ fmtSec(diveStats.totalTime) }}
      .info-row(:title='"Worst sink rate over any single dive"')
        span.k {{ $t('Max sink') }}
        span.v {{ diveStats.maxSink.toFixed(1) }} m/s
    .list
      button.row(
        v-for='d in dives',
        :key='d.index',
        ref='rows',
        :class='{active: d.index == selectedIndex}',
        @click='onRowClick(d)')
        span.idx D{{ d.index + 1 }}
        span.drop {{ Math.round(-d.dz) }}m
        span.sink {{ d.sink.toFixed(1) }}m/s
    .info
      .info-title {{ $t('Dive') }} {{ selectedIndex + 1 }}
      .info-row(:title='"Altitude at dive start"')
        span.k {{ $t('Start') }}
        span.v {{ Math.round(selectedDive.eleA) }} m
      .info-row(:title='"Altitude at dive end"')
        span.k {{ $t('End') }}
        span.v {{ Math.round(selectedDive.eleB) }} m
      .info-row(:title='"Altitude lost"')
        span.k {{ $t('Drop') }}
        span.v {{ Math.round(-selectedDive.dz) }} m
      .info-row(:title='"Time spent in this dive (mm:ss)"')
        span.k {{ $t('Duration') }}
        span.v {{ fmtSec(selectedDive.dt) }}
      .info-row(:title='"Average vertical speed (negative = down)"')
        span.k {{ $t('Sink rate') }}
        span.v {{ selectedDive.sink.toFixed(1) }} m/s
      .info-row(:title='"Average ground speed"')
        span.k {{ $t('Speed') }}
        span.v {{ selectedDive.speed.toFixed(0) }} km/h
</template>


<style lang="stylus">
.dives-panel
  display flex
  flex 1
  min-width 0
  min-height 0

  .empty
    margin auto
    color #555
    font-size 12px

  .list
    width 13em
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

      .drop, .sink
        text-align right

      &:hover
        background #222

      &.active
        background #2a3a4a
        color #eee

  .info
    flex 0 0 auto
    width 13em
    border-right 1px solid #333
    background #1a1a1a
    padding 6px 8px
    display flex
    flex-direction column
    gap 2px
    font-size 12px

    .info-title
      color #888
      text-transform uppercase
      letter-spacing 0.5px
      font-size 11px
      margin-bottom 4px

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
</style>
