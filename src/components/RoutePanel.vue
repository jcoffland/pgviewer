<script>
import {currentLang} from '../i18n/index.js'
import {Coord}       from '../analysis/coord.js'
import {TYPE_ICONS}  from '../icons/typeIcons.js'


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
    selectedIndex: {type: Number, default: -1},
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

    // Build the displayed point list. Layout differs by route kind:
    //
    //   triangle (tri/fai): S, T1, T2, T3, E  (5 points)
    //                       Tn = scoring turnpoints. Closing leg
    //                       T3→T1 is shown after T3 in row order.
    //
    //   free / OD:          S, T0, T1, T2, T3, T4, E  (7 points)
    //                       T0 = solver's optimal start of leg 1
    //                            (legs[0].a; usually != track start S).
    //                       T1..T3 = the 3 scoring turnpoints.
    //                       T4 = solver's optimal end of leg 4
    //                            (legs[3].b; usually != track end E).
    //                       T0 and T4 are leg endpoints, not real TPs;
    //                       they don't get the TP icon in 3D and the
    //                       panel renders them as plain points.
    //
    // S/E are takeoff/landing (track endpoints) and have their own
    // kind so the row template can show distinct icons / styling.
    points() {
      const r = this.route
      if (!r || !r.legs || !r.legs.length) return []
      const t = this.selectedFlight?.track
      if (!t || t.lat.length < 2) return []
      const code  = this.score?.code
      const isTri = code == 'tri' || code == 'fai'
      const out   = []
      out.push({kind: 'takeoff', label: 'S', coord: t.coord(0)})
      if (isTri) {
        r.tps.forEach((p, i) => out.push({
          kind:  'tp',
          label: 'T' + (i + 1),
          coord: Coord.deg(p.lat, p.lon, p.ele),
        }))
      } else {
        // Free / OD: walk the leg chain to recover all 5 endpoints.
        // legs[0].a = T0, legs[0].b = legs[1].a = T1, ..., legs[3].b = T4.
        const ptsCoords = [r.legs[0].a]
        for (const l of r.legs) ptsCoords.push(l.b)
        ptsCoords.forEach((p, i) => out.push({
          kind:  i == 0 || i == ptsCoords.length - 1 ? 'leg-end' : 'tp',
          label: 'T' + i,
          coord: Coord.deg(p.lat, p.lon, p.ele),
        }))
      }
      out.push({
        kind:  'landing',
        label: 'E',
        coord: t.coord(t.lat.length - 1),
      })
      return out
    },

    // Display rows: alternating point + leg.
    //   Triangle: S, T1, L1, T2, L2, T3, L3, E
    //   Free:     S, T0, L1, T1, L2, T2, L3, T3, L4, T4, E
    //
    // Each leg row carries its own a/b coords (not just an index) so
    // the parent can fly to it without re-deriving point ↔ leg
    // alignment. Each point row carries its coord. Selection by
    // row index is purely a panel-internal UI concern.
    rows() {
      const pts  = this.points
      if (!pts.length) return []
      const legs = this.route?.legs || []

      const out = []
      const pushPoint = p => out.push({
        row:   out.length,
        type:  'point',
        kind:  p.kind,
        label: p.label,
        coord: p.coord,
      })
      const pushLeg = (l, idx) => {
        const a = Coord.deg(l.a.lat, l.a.lon, l.a.ele)
        const b = Coord.deg(l.b.lat, l.b.lon, l.b.ele)
        const dist = a.distanceTo(b)
        const brg  = (a.initialBearingTo(b) * 180 / Math.PI + 360) % 360
        out.push({
          row:    out.length,
          type:   'leg',
          legIdx: idx + 1,
          label:  'L' + (idx + 1),
          a, b,
          eleA:   a.ele, eleB: b.ele,
          dist, brg,
        })
      }

      // S row (always first).
      pushPoint(pts[0])
      // Indices into pts for the points that bracket the legs.
      // Triangle: pts = [S, T1, T2, T3, E]; legs hang between
      //   T1..T3 with the closing leg L3 placed after T3.
      // Free: pts = [S, T0, T1, T2, T3, T4, E]; legs hang between
      //   T0..T4 (legs are L1..L4, sandwiched between adjacent Ts).
      const tpStart = 1
      const tpEnd   = pts.length - 1
      for (let i = tpStart; i < tpEnd; i++) {
        pushPoint(pts[i])
        // The leg AFTER pts[i]:
        //   triangle: leg index = i - 1 (T1→L1, T2→L2, T3→L3 closing)
        //   free:     leg index = i - 1 (T0→L1, T1→L2, ..., T3→L4)
        const legIdx = i - 1
        if (legIdx < legs.length) pushLeg(legs[legIdx], legIdx)
      }
      // E row (always last).
      pushPoint(pts[pts.length - 1])
      return out
    },

    selectedRow() {
      if (this.selectedIndex < 0) return null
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
      // Clamp out-of-range; no auto-select. Tab opens with nothing
      // selected so the global info box is visible by default.
      if (0 <= this.selectedIndex && this.rows.length <= this.selectedIndex)
        this.setSelected(-1)
    },

    onRowClick(r) {
      // Toggle: clicking the active row deselects (global info box
      // returns). Clicking any other row selects it and flies to it.
      if (r.row == this.selectedIndex) {
        this.setSelected(-1)
        return
      }
      this.setSelected(r.row)
      if (r.type == 'point')
        this.$emit('fly-to', {type: 'point', kind: r.kind, coord: r.coord})
      else
        this.$emit('fly-to', {type: 'leg', a: r.a, b: r.b})
    },

    // Move selection by `delta` (±1) with wraparound, fly to the new
    // row. First press when nothing is selected (selectedIndex < 0)
    // lands on row 0 regardless of direction; subsequent presses
    // step from there.
    step(delta) {
      const n = this.rows.length
      if (!n) return
      const cur0 = this.selectedIndex < 0 ? 0
        : ((this.selectedIndex + delta) % n + n) % n
      const r    = this.rows[cur0]
      if (!r) return
      this.setSelected(cur0)
      if (r.type == 'point')
        this.$emit('fly-to', {type: 'point', kind: r.kind, coord: r.coord})
      else
        this.$emit('fly-to', {type: 'leg', a: r.a, b: r.b})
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
      if (r.kind == 'leg-end') return this.$t('Leg endpoint') + ' ' + r.label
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
    .info(v-if='!selectedRow')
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
    .info(v-else-if='selectedRow.type == "point"')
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
    .info(v-else)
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
  background #1a1a1a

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

      &.leg.active
        background #3a3a3a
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
        display inline-flex
        align-items center
        gap 4px

        .type-icon
          width 14px
          height 14px
          flex 0 0 auto
</style>
