<script>
import {currentLang} from '../i18n/index.js'


// Waypoints tab. Alternating list: declared turnpoint, leg-to-next,
// turnpoint, leg-to-next, .... Each row clickable; click selects and
// flies to that point or leg. Three columns: track-info | list |
// per-row info. The per-row info shows different fields depending on
// whether the selected row is a tp or a leg.
export default {
  props: {
    flights:       {type: Array, required: true},
    selectedId:    {default: null},
    hoverTime:     {type: Number, default: null},
    active:        Boolean,
    selectedIndex: {type: Number, default: -1},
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

    // Alternating rows. Row 2k = tp k. Row 2k+1 = leg from tp k to tp k+1.
    // Interior turnpoints only: drop the first (TAKEOFF) and last
    // (LANDING) entries by IGC C-record convention. They aren't part
    // of the task. Also filter out null-island sentinels among what
    // remains. Row labels W1..Wn use the position within the visible
    // (interior) list, not the C-record index.
    rows() {
      const decl = this.declaration
      if (!decl || !decl.tps || decl.tps.length < 3) return []
      const isNull = c => c.lat == 0 && c.lon == 0
      const interior = decl.tps.slice(1, -1).filter(tp => !isNull(tp.coord))
      const out = []
      for (let i = 0; i < interior.length; i++) {
        const tp = interior[i]
        out.push({
          row:    out.length,
          type:   'tp',
          tpIdx:  i,
          name:   tp.name || `TP${i + 1}`,
          coord:  tp.coord,
          radius: tp.radius,
        })
        if (i < interior.length - 1) {
          const a = tp.coord
          const b = interior[i + 1].coord
          const dist = a.distanceTo(b)
          const brg  = (a.initialBearingTo(b) * 180 / Math.PI + 360) % 360
          out.push({
            row:      out.length,
            type:     'leg',
            legIdx:   i,
            fromName: tp.name             || `TP${i + 1}`,
            toName:   interior[i + 1].name || `TP${i + 2}`,
            dist, brg,
          })
        }
      }
      return out
    },

    selectedRow() {
      if (this.selectedIndex < 0) return null
      return this.rows[this.selectedIndex] || null
    },

    taskStats() {
      const decl = this.declaration
      if (!decl) return null
      const tps  = decl.tps || []
      const legs = this.rows.filter(r => r.type == 'leg')
      let total = 0
      for (const l of legs) total += l.dist
      return {
        name:  decl.name || this.$t('(unnamed)'),
        count: tps.length,
        legs:  legs.length,
        total,
      }
    },
  },

  watch: {
    flights:      'onFlightsChanged',
    selectedId:   'onFlightsChanged',
    selectedIndex(v) {
      if (v < 0) return
      this.$nextTick(() => {
        const row = this.$refs.rowEls && this.$refs.rowEls[v]
        if (row) row.scrollIntoView({block: 'nearest'})
      })
    },
  },

  methods: {
    setSelected(i) {
      if (i != this.selectedIndex) this.$emit('update:selectedIndex', i)
    },

    onFlightsChanged() {
      // Clamp out-of-range; no auto-select.
      if (0 <= this.selectedIndex && this.rows.length <= this.selectedIndex)
        this.setSelected(-1)
    },

    onRowClick(r) {
      // Toggle: click active row → deselect; otherwise select + fly.
      if (r.row == this.selectedIndex) {
        this.setSelected(-1)
        return
      }
      this.setSelected(r.row)
      this.$emit('fly-to', r.row)
    },

    step(delta) {
      const n = this.rows.length
      if (!n) return
      const cur0 = this.selectedIndex < 0 ? 0
        : ((this.selectedIndex + delta) % n + n) % n
      this.setSelected(cur0)
      this.$emit('fly-to', cur0)
    },

    fmtDeg(rad) {
      return (rad * 180 / Math.PI).toFixed(5) + '\u00b0'
    },

    fmtBrg(d) {
      return Math.round(d).toString().padStart(3, '0') + '\u00b0'
    },
  },
}
</script>


<template lang="pug">
.waypoints-panel
  .empty(v-if='!selectedFlight') {{ $t('Select a flight') }}
  .empty(v-else-if='!declaration') {{ $t('No task declared') }}
  .empty(v-else-if='!rows.length') {{ $t('No waypoints') }}
  template(v-else)
    .list
      button.row(
        v-for='r in rows',
        :key='r.row',
        ref='rowEls',
        :class='[r.type, {active: r.row == selectedIndex}]',
        @click='onRowClick(r)')
        template(v-if='r.type == "tp"')
          span.idx W{{ r.tpIdx + 1 }}
          span.name {{ r.name }}
        template(v-else)
          span.idx L{{ r.legIdx + 1 }}
          span.dist {{ (r.dist / 1000).toFixed(1) }}km
          span.brg {{ fmtBrg(r.brg) }}
    .info(v-if='!selectedRow')
      .info-row(:title='"Declared task name"')
        span.k {{ $t('Name') }}
        span.v {{ taskStats.name }}
      .info-row(:title='"Sum of all leg distances"')
        span.k {{ $t('Total dist') }}
        span.v {{ (taskStats.total / 1000).toFixed(1) }} km
    .info(v-else-if='selectedRow.type == "tp"')
      .info-title {{ $t('Waypoint') }} {{ selectedRow.tpIdx + 1 }}
      .info-row(:title='"Turnpoint name"')
        span.k {{ $t('Name') }}
        span.v {{ selectedRow.name }}
      .info-row(:title='"Latitude in decimal degrees"')
        span.k {{ $t('Lat') }}
        span.v {{ fmtDeg(selectedRow.coord.lat) }}
      .info-row(:title='"Longitude in decimal degrees"')
        span.k {{ $t('Lon') }}
        span.v {{ fmtDeg(selectedRow.coord.lon) }}
      .info-row(:title='"Declared altitude (m)"')
        span.k {{ $t('Altitude') }}
        span.v {{ Math.round(selectedRow.coord.ele) }} m
      .info-row(v-if='selectedRow.radius', :title='"Cylinder/observation radius"')
        span.k {{ $t('Radius') }}
        span.v {{ Math.round(selectedRow.radius) }} m
    .info(v-else)
      .info-title {{ $t('Leg') }} {{ selectedRow.legIdx + 1 }}
      .info-row(:title='"Starting waypoint"')
        span.k {{ $t('From') }}
        span.v {{ selectedRow.fromName }}
      .info-row(:title='"Ending waypoint"')
        span.k {{ $t('To') }}
        span.v {{ selectedRow.toName }}
      .info-row(:title='"Great-circle distance"')
        span.k {{ $t('Distance') }}
        span.v {{ (selectedRow.dist / 1000).toFixed(2) }} km
      .info-row(:title='"Initial bearing"')
        span.k {{ $t('Bearing') }}
        span.v {{ fmtBrg(selectedRow.brg) }}
</template>


<style lang="stylus">
.waypoints-panel
  display flex
  flex 1
  min-width 0
  min-height 0
  background #1a1a1a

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
      gap 6px
      align-items baseline
      overflow hidden
      text-overflow ellipsis

      &.tp
        grid-template-columns 2.6em 1fr

      &.leg
        grid-template-columns 2.6em 1fr 1fr
        background #161616
        color #999

      .idx
        color #888

      .name
        text-align left
        overflow hidden
        text-overflow ellipsis

      .dist, .brg
        text-align right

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

    &:last-child
      border-right none

    .info-title
      color #ccc
      text-transform uppercase
      letter-spacing 0.5px
      font-size 13px
      font-weight 600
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
