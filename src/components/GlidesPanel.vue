<script>
import {currentLang} from '../i18n/index.js'


// Glides tab. Three columns:
//   - list of glide segments (left, scrollable)
//   - track-level glide stats (count, totals, best L/D)
//   - per-glide details for the selected row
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
        const speed = dt ? 3.6 * dist / dt : 0  // km/h
        out[s] = {
          index: s,
          a, b,
          eleA:  t.ele[a],
          eleB:  t.ele[b],
          dt, dz, dist, ld, speed,
        }
      }
      return out
    },

    selectedGlide() {
      return this.glides[this.selectedIndex] || null
    },

    glideStats() {
      const gs = this.glides
      if (!gs.length) return null
      let totalDist = 0, totalTime = 0, totalDz = 0, bestLd = 0
      for (const g of gs) {
        totalDist += g.dist
        totalTime += g.dt
        totalDz   += g.dz
        if (Number.isFinite(g.ld) && bestLd < g.ld) bestLd = g.ld
      }
      return {count: gs.length, totalDist, totalTime, totalDz, bestLd}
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
      if (!this.glides.length) this.setSelected(0)
      else if (this.glides.length <= this.selectedIndex) this.setSelected(0)
    },

    onRowClick(g) {
      this.setSelected(g.index)
      this.$emit('fly-to', g.index)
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
  },
}
</script>


<template lang="pug">
.glides-panel
  .empty(v-if='!selectedFlight') {{ $t('Select a flight') }}
  .empty(v-else-if='!glides.length') {{ $t('No glides detected') }}
  template(v-else)
    .info
      .info-title {{ $t('Track') }}
      .info-row(:title='"Number of glide segments"')
        span.k {{ $t('Count') }}
        span.v {{ glideStats.count }}
      .info-row(:title='"Sum of glide distances"')
        span.k {{ $t('Total dist') }}
        span.v {{ (glideStats.totalDist / 1000).toFixed(1) }} km
      .info-row(:title='"Time spent gliding"')
        span.k {{ $t('Total time') }}
        span.v {{ fmtSec(glideStats.totalTime) }}
      .info-row(:title='"Net altitude change across all glides"')
        span.k {{ $t('Net dz') }}
        span.v {{ Math.round(glideStats.totalDz) }} m
      .info-row(:title='"Best glide ratio achieved on any single glide"')
        span.k {{ $t('Best L/D') }}
        span.v {{ fmtLd(glideStats.bestLd) }}:1
    .list
      button.row(
        v-for='g in glides',
        :key='g.index',
        ref='rows',
        :class='{active: g.index == selectedIndex}',
        @click='onRowClick(g)')
        span.idx G{{ g.index + 1 }}
        span.dist {{ (g.dist / 1000).toFixed(1) }}km
        span.ld {{ fmtLd(g.ld) }}:1
    .info
      .info-title {{ $t('Glide') }} {{ selectedIndex + 1 }}
      .info-row(:title='"Altitude at glide start"')
        span.k {{ $t('Start') }}
        span.v {{ Math.round(selectedGlide.eleA) }} m
      .info-row(:title='"Altitude at glide end"')
        span.k {{ $t('End') }}
        span.v {{ Math.round(selectedGlide.eleB) }} m
      .info-row(:title='"Altitude lost"')
        span.k {{ $t('Drop') }}
        span.v {{ Math.round(-selectedGlide.dz) }} m
      .info-row(:title='"Straight-line distance"')
        span.k {{ $t('Distance') }}
        span.v {{ (selectedGlide.dist / 1000).toFixed(2) }} km
      .info-row(:title='"Time spent in this glide (mm:ss)"')
        span.k {{ $t('Duration') }}
        span.v {{ fmtSec(selectedGlide.dt) }}
      .info-row(:title='"Glide ratio: distance / altitude lost"')
        span.k {{ $t('L/D') }}
        span.v {{ fmtLd(selectedGlide.ld) }}:1
      .info-row(:title='"Average ground speed"')
        span.k {{ $t('Speed') }}
        span.v {{ selectedGlide.speed.toFixed(0) }} km/h
</template>


<style lang="stylus">
.glides-panel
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

      .dist, .ld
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
