<script>
import {currentLang} from '../i18n/index.js'
import {Coord}       from '../igc/coord.js'
import {TYPE_ICONS}  from '../igc/typeIcons.js'


// Route tab. Alternating list for the SCORING route (the optimised
// route that the scorer found through the actual track, not the
// declared task): turnpoint, leg-to-next, turnpoint, ... Track-info
// shows scoring rule, total distance, and points. Per-row info shows
// either turnpoint coordinates or leg distance/bearing/altitudes.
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

    score() {
      return this.selectedFlight?.score || null
    },

    route() {
      return this.score?.route || null
    },

    // Build the full set of points: takeoff (first track fix) +
    // scoring tps + landing (last track fix). The bookend points and
    // their adjoining legs aren't part of the scoring distance but the
    // user wants to see them in the panel and be able to fly to them.
    points() {
      const r = this.route
      if (!r || !r.tps || !r.tps.length) return []
      const t = this.selectedFlight?.track
      const out = []
      if (t && 2 <= t.lat.length) out.push({
        kind: 'takeoff',
        label: 'S',
        coord: t.coord(0),
      })
      r.tps.forEach((p, i) => out.push({
        kind: 'tp',
        label: 'T' + (i + 1),
        coord: Coord.deg(p.lat, p.lon, p.ele),
      }))
      if (t && 2 <= t.lat.length) out.push({
        kind: 'landing',
        label: 'E',
        coord: t.coord(t.lat.length - 1),
      })
      return out
    },

    // Rows in display order: S, T1, L1, T2, L2, ..., Tn, E. Legs sit
    // BETWEEN scoring tps only — no leg from S to T1, no leg from Tn
    // to E. legIdx is 1-based within the scoring-only sequence.
    rows() {
      const pts = this.points
      if (!pts.length) return []
      const out = []
      let legCounter = 0
      for (let i = 0; i < pts.length; i++) {
        const p = pts[i]
        out.push({
          row:   out.length,
          type:  'point',
          ptIdx: i,
          kind:  p.kind,
          label: p.label,
          coord: p.coord,
        })
        const next = pts[i + 1]
        if (!next) continue
        // Only emit a leg row when both endpoints are scoring tps.
        if (p.kind != 'tp' || next.kind != 'tp') continue
        legCounter++
        const a = p.coord
        const b = next.coord
        const dist = a.distanceTo(b)
        const brg  = (a.initialBearingTo(b) * 180 / Math.PI + 360) % 360
        out.push({
          row:    out.length,
          type:   'leg',
          legIdx: legCounter,
          label:  'L' + legCounter,
          eleA:   a.ele, eleB: b.ele,
          dist, brg,
        })
      }
      return out
    },

    selectedRow() {
      return this.rows[this.selectedIndex] || null
    },

    routeStats() {
      if (!this.score || !this.route) return null
      const scoredLegs = this.rows.filter(r => r.type == 'leg')
      let total = 0
      for (const l of scoredLegs) total += l.dist
      const TYPE_NAMES = {free: 'Free', triangle: 'Triangle', fai: 'FAI'}
      const type = this.score.icon || 'free'
      return {
        type,
        typeName: this.$t(TYPE_NAMES[type] || 'Free'),
        bonus:    this.score.bonus,
        distance: this.score.distance,    // km, from scorer
        points:   this.score.score,
        sumDist:  total / 1000,           // km
      }
    },

    typeIcon() {
      const t = this.routeStats?.type || 'free'
      return TYPE_ICONS[t] || TYPE_ICONS.free
    },
  },

  watch: {
    flights:      'onFlightsChanged',
    selectedId:   'onFlightsChanged',
    selectedIndex(v) {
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
      if (!this.rows.length) this.setSelected(0)
      else if (this.rows.length <= this.selectedIndex) this.setSelected(0)
    },

    onRowClick(r) {
      this.setSelected(r.row)
      this.$emit('fly-to', r.row)
    },

    fmtDeg(rad) {
      return (rad * 180 / Math.PI).toFixed(5) + '\u00b0'
    },

    fmtBrg(d) {
      return Math.round(d).toString().padStart(3, '0') + '\u00b0'
    },

    pointTitle(r) {
      if (r.kind == 'takeoff') return this.$t('Takeoff')
      if (r.kind == 'landing') return this.$t('Landing')
      const i = r.label.replace(/^T/, '')
      return this.$t('Turnpoint') + ' ' + i
    },
  },
}
</script>


<template lang="pug">
.route-panel
  .empty(v-if='!selectedFlight') {{ $t('Select a flight') }}
  .empty(v-else-if='!route') {{ $t('No scoring route') }}
  .empty(v-else-if='!rows.length') {{ $t('No turnpoints') }}
  template(v-else)
    .info
      .info-title {{ $t('Route') }}
      .info-row(:title='"Scoring type"')
        span.k {{ $t('Type') }}
        span.v
          img.type-icon(:src='typeIcon')
          | {{ routeStats.typeName }}
      .info-row(v-if='routeStats.bonus != null', :title='"Distance bonus multiplier"')
        span.k {{ $t('Bonus') }}
        span.v {{ routeStats.bonus.toFixed(2) }}x
      .info-row(v-if='routeStats.distance != null', :title='"Scored distance"')
        span.k {{ $t('Distance') }}
        span.v {{ routeStats.distance.toFixed(2) }} km
      .info-row(v-if='routeStats.points != null', :title='"Scored points"')
        span.k {{ $t('Points') }}
        span.v {{ routeStats.points.toFixed(2) }}
    .list
      button.row(
        v-for='r in rows',
        :key='r.row',
        ref='rowEls',
        :class='[r.type, r.kind, {active: r.row == selectedIndex}]',
        @click='onRowClick(r)')
        template(v-if='r.type == "point"')
          span.idx {{ r.label }}
          span.alt {{ Math.round(r.coord.ele) }}m
        template(v-else)
          span.idx {{ r.label }}
          span.dist {{ (r.dist / 1000).toFixed(1) }}km
          span.brg {{ fmtBrg(r.brg) }}
    .info(v-if='selectedRow && selectedRow.type == "point"')
      .info-title {{ pointTitle(selectedRow) }}
      .info-row(:title='"Latitude"')
        span.k {{ $t('Lat') }}
        span.v {{ fmtDeg(selectedRow.coord.lat) }}
      .info-row(:title='"Longitude"')
        span.k {{ $t('Lon') }}
        span.v {{ fmtDeg(selectedRow.coord.lon) }}
      .info-row(:title='"Altitude at the matching track fix"')
        span.k {{ $t('Altitude') }}
        span.v {{ Math.round(selectedRow.coord.ele) }} m
    .info(v-else-if='selectedRow && selectedRow.type == "leg"')
      .info-title {{ $t('Leg') }} {{ selectedRow.legIdx }}
      .info-row(:title='"Distance from this point to the next"')
        span.k {{ $t('Distance') }}
        span.v {{ (selectedRow.dist / 1000).toFixed(2) }} km
      .info-row(:title='"Initial bearing"')
        span.k {{ $t('Bearing') }}
        span.v {{ fmtBrg(selectedRow.brg) }}
      .info-row(:title='"Altitude at leg start"')
        span.k {{ $t('Start alt') }}
        span.v {{ Math.round(selectedRow.eleA) }} m
      .info-row(:title='"Altitude at leg end"')
        span.k {{ $t('End alt') }}
        span.v {{ Math.round(selectedRow.eleB) }} m
      .info-row(:title='"Net altitude change"')
        span.k {{ $t('dz') }}
        span.v {{ Math.round(selectedRow.eleB - selectedRow.eleA) }} m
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
      gap 6px
      align-items baseline

      &.point
        grid-template-columns 2.6em 1fr

      &.takeoff, &.landing
        color #aaa

      &.leg
        grid-template-columns 2.6em 1fr 1fr
        background #161616
        color #999

      .idx
        color #888

      .alt, .dist, .brg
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

    &:last-child
      border-right none

    .info-title
      color #888
      text-transform uppercase
      letter-spacing 0.5px
      font-size 11px
      margin-bottom 4px

    // Leading section header ("ROUTE", "TASK"): larger and bold so
    // it reads as the column's title rather than another row label.
    &:first-of-type .info-title
      font-size 13px
      font-weight 600
      color #ccc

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
        display inline-flex
        align-items center
        gap 4px

        .type-icon
          width 14px
          height 14px
          flex 0 0 auto
</style>
