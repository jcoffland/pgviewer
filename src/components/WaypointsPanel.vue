<script>
import {currentLang} from '../i18n/index.js'


// Waypoints tab. Three columns:
//   - list of declared turnpoints (left, scrollable)
//   - track-level summary (count, task name)
//   - per-waypoint details (lat/lon/alt/radius)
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

    waypoints() {
      const decl = this.declaration
      if (!decl || !decl.tps) return []
      return decl.tps.map((tp, i) => ({
        index:  i,
        name:   tp.name || `TP${i}`,
        coord:  tp.coord,
        radius: tp.radius,
      }))
    },

    selectedWaypoint() {
      return this.waypoints[this.selectedIndex] || null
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
      if (!this.waypoints.length) this.setSelected(0)
      else if (this.waypoints.length <= this.selectedIndex) this.setSelected(0)
    },

    onRowClick(w) {
      this.setSelected(w.index)
      this.$emit('fly-to', w.index)
    },

    fmtDeg(rad) {
      return (rad * 180 / Math.PI).toFixed(5) + '\u00b0'
    },
  },
}
</script>


<template lang="pug">
.waypoints-panel
  .empty(v-if='!selectedFlight') {{ $t('Select a flight') }}
  .empty(v-else-if='!declaration') {{ $t('No task declared') }}
  .empty(v-else-if='!waypoints.length') {{ $t('No waypoints') }}
  template(v-else)
    .info
      .info-title {{ $t('Task') }}
      .info-row(:title='"Declared task name"')
        span.k {{ $t('Name') }}
        span.v {{ declaration.name || $t('(unnamed)') }}
      .info-row(:title='"Number of declared turnpoints"')
        span.k {{ $t('Count') }}
        span.v {{ waypoints.length }}
    .list
      button.row(
        v-for='w in waypoints',
        :key='w.index',
        ref='rows',
        :class='{active: w.index == selectedIndex}',
        @click='onRowClick(w)')
        span.idx W{{ w.index + 1 }}
        span.name {{ w.name }}
    .info
      .info-title {{ $t('Waypoint') }} {{ selectedIndex + 1 }}
      .info-row(:title='"Turnpoint name"')
        span.k {{ $t('Name') }}
        span.v {{ selectedWaypoint.name }}
      .info-row(:title='"Latitude in decimal degrees"')
        span.k {{ $t('Lat') }}
        span.v {{ fmtDeg(selectedWaypoint.coord.lat) }}
      .info-row(:title='"Longitude in decimal degrees"')
        span.k {{ $t('Lon') }}
        span.v {{ fmtDeg(selectedWaypoint.coord.lon) }}
      .info-row(:title='"Declared altitude (m)"')
        span.k {{ $t('Altitude') }}
        span.v {{ Math.round(selectedWaypoint.coord.ele) }} m
      .info-row(v-if='selectedWaypoint.radius != null', :title='"Cylinder/observation radius"')
        span.k {{ $t('Radius') }}
        span.v {{ Math.round(selectedWaypoint.radius) }} m
</template>


<style lang="stylus">
.waypoints-panel
  display flex
  flex 1
  min-width 0
  min-height 0

  .empty
    margin auto
    color #555
    font-size 12px

  .list
    width 14em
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
      grid-template-columns 2.6em 1fr
      gap 6px
      align-items baseline
      overflow hidden
      text-overflow ellipsis

      .idx
        color #888

      .name
        text-align left
        overflow hidden
        text-overflow ellipsis

      &:hover
        background #222

      &.active
        background #2a3a4a
        color #eee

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
