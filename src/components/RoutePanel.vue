<script>
import {currentLang} from '../i18n/index.js'


// Route tab. Three columns:
//   - list of declared legs (turnpoint i to turnpoint i+1)
//   - track-level task stats (name, total distance, leg count)
//   - per-leg details (from/to, distance, bearing)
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

    declaration() {
      return this.selectedFlight?.track?.declaration || null
    },

    legs() {
      const decl = this.declaration
      if (!decl || !decl.tps || decl.tps.length < 2) return []
      const tps = decl.tps
      const out = new Array(tps.length - 1)
      for (let i = 0; i < tps.length - 1; i++) {
        const a   = tps[i].coord
        const b   = tps[i + 1].coord
        const dist = a.distanceTo(b)
        const brg  = (a.initialBearingTo(b) * 180 / Math.PI + 360) % 360
        out[i] = {
          index:   i,
          from:    tps[i].name     || `TP${i}`,
          to:      tps[i + 1].name || `TP${i + 1}`,
          dist, brg,
          eleA:    a.ele,
        }
      }
      return out
    },

    selectedLeg() {
      return this.legs[this.selectedIndex] || null
    },

    taskStats() {
      const decl = this.declaration
      if (!decl) return null
      let total = 0
      for (const l of this.legs) total += l.dist
      return {
        name:  decl.name || this.$t('(unnamed)'),
        legs:  this.legs.length,
        total,
      }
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
      if (!this.legs.length) this.setSelected(0)
      else if (this.legs.length <= this.selectedIndex) this.setSelected(0)
    },

    onRowClick(l) {
      this.setSelected(l.index)
      this.$emit('fly-to', l.index)
    },

    fmtBrg(d) {
      return Math.round(d).toString().padStart(3, '0') + '\u00b0'
    },
  },
}
</script>


<template lang="pug">
.route-panel
  .empty(v-if='!selectedFlight') {{ $t('Select a flight') }}
  .empty(v-else-if='!declaration') {{ $t('No task declared') }}
  .empty(v-else-if='!legs.length') {{ $t('Task has no legs') }}
  template(v-else)
    .info
      .info-title {{ $t('Task') }}
      .info-row(:title='"Declared task name from the IGC C records"')
        span.k {{ $t('Name') }}
        span.v {{ taskStats.name }}
      .info-row(:title='"Number of legs"')
        span.k {{ $t('Legs') }}
        span.v {{ taskStats.legs }}
      .info-row(:title='"Sum of all leg distances"')
        span.k {{ $t('Total dist') }}
        span.v {{ (taskStats.total / 1000).toFixed(1) }} km
    .list
      button.row(
        v-for='l in legs',
        :key='l.index',
        ref='rows',
        :class='{active: l.index == selectedIndex}',
        @click='onRowClick(l)')
        span.idx L{{ l.index + 1 }}
        span.dist {{ (l.dist / 1000).toFixed(1) }}km
        span.brg {{ fmtBrg(l.brg) }}
    .info
      .info-title {{ $t('Leg') }} {{ selectedIndex + 1 }}
      .info-row(:title='"Starting turnpoint"')
        span.k {{ $t('From') }}
        span.v {{ selectedLeg.from }}
      .info-row(:title='"Ending turnpoint"')
        span.k {{ $t('To') }}
        span.v {{ selectedLeg.to }}
      .info-row(:title='"Great-circle distance between turnpoints"')
        span.k {{ $t('Distance') }}
        span.v {{ (selectedLeg.dist / 1000).toFixed(2) }} km
      .info-row(:title='"Initial great-circle bearing from start to end"')
        span.k {{ $t('Bearing') }}
        span.v {{ fmtBrg(selectedLeg.brg) }}
      .info-row(:title='"Declared turnpoint altitude (m)"')
        span.k {{ $t('Start alt') }}
        span.v {{ Math.round(selectedLeg.eleA) }} m
</template>


<style lang="stylus">
.route-panel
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

      .dist, .brg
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
