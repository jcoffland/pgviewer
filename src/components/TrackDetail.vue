<script>
// Per-flight detail panel. Renders the selected flight's metadata as a
// key/value list: glider, site, distance, points, bonus, airtime,
// date, start/end UTC, altitude metrics, comments, filename.

import {TYPE_ICONS} from '../icons/typeIcons.js'
import {legendFor, legendTitle, dateStr, timeStr}
  from '../util/trackFormat.js'


export default {
  name: 'TrackDetail',
  props: {
    flight: {type: Object, required: true},
  },
  methods: {
    legendFor, legendTitle, dateStr, timeStr,

    distanceKm(f) {
      // Prefer the optimized XC scoring distance when available; else
      // fall back to the cumulative haversine distance along the track.
      if (f.score) return f.score.distance.toFixed(2)
      const s = f.track.s
      return s.length ? (s[s.length - 1] / 1000).toFixed(2) : '0.00'
    },

    typeIcon(f)  { return f.score ? TYPE_ICONS[f.score.icon] : null },
    typeLabel(f) { return f.score ? f.score.name : '' },
    pointsStr(f) { return f.score ? f.score.score.toFixed(2) : '—' },
    bonusStr(f)  { return f.score ? f.score.bonus.toFixed(1) + 'x' : '—' },

    routeTitle(f) {
      const parts = [`${this.distanceKm(f)} km`]
      if (f.score) parts.push(f.score.name)
      parts.push(this.pointsStr(f))
      return parts.join(' · ')
    },

    // Flag emoji from a 2-letter ISO country code, via regional
    // indicator codepoints. Rendering depends on platform fonts; falls
    // back to the letters themselves where flags aren't available.
    flagEmoji(iso) {
      if (!iso || iso.length != 2) return ''
      const A = 0x1F1E6   // 'A' regional indicator
      return String.fromCodePoint(
        A + iso.charCodeAt(0) - 65,
        A + iso.charCodeAt(1) - 65)
    },

    siteText(f)  { return f.takeoff ? f.takeoff.name : '' },
    siteFlag(f)  { return f.takeoff ? this.flagEmoji(f.takeoff.iso) : '' },
    siteTitle(f) {
      if (!f.takeoff) return ''
      return f.takeoff.name + ', ' + f.takeoff.country
    },

    maxAlt(f) {
      const b = f.track.bounds.ele
      return b ? `${Math.round(b.max)} m` : '—'
    },

    // Largest altitude gain inside any single thermal: max(ele) - min(ele)
    // over the thermal's index range. Robust to ragged entry/exit.
    maxAltGain(f) {
      const ths = f.track.thermals
      if (!ths || !ths.length) return '—'
      const ele = f.track.ele
      let best = 0
      for (const [a, b] of ths) {
        let lo = Infinity, hi = -Infinity
        for (let i = a; i <= b; i++) {
          const e = ele[i]
          if (e < lo) lo = e
          if (hi < e) hi = e
        }
        if (best < hi - lo) best = hi - lo
      }
      return `${Math.round(best)} m`
    },

    maxClimb(f) {
      const b = f.track.bounds.climb
      return b ? `${b.max.toFixed(1)} m/s` : '—'
    },

    maxSink(f) {
      const b = f.track.bounds.climb
      return b ? `${(-b.min).toFixed(1)} m/s` : '—'
    },

    avgSpeed(f) {
      const t = f.track.t
      if (t.length < 2) return '—'
      const dt = t[t.length - 1] - t[0]
      if (!dt) return '—'
      const km = f.score
        ? f.score.distance
        : (f.track.s.length ? f.track.s[f.track.s.length - 1] / 1000 : 0)
      return `${(km * 3600 / dt).toFixed(2)} km/h`
    },

    durationStr(f) {
      const t = f.track.t
      if (t.length < 2) return ''
      const secs = t[t.length - 1] - t[0]
      const h = Math.floor(secs / 3600)
      const m = Math.floor((secs % 3600) / 60)
      return h ? `${h}h ${m}m` : `${m}m`
    },

    comments(f) {
      const t = f.track
      return t.remark || t.device || ''
    },
  },
}
</script>


<template lang="pug">
section.detail-section
  .detail
    .detail-head
      .swatch(:style='{background: flight.color}')
      .detail-title(:title='legendTitle(flight)') {{ legendFor(flight) }}

    .detail-cols
      //- Column 1: identity + when. Equipment, place, and timing.
      .detail-col
        .detail-row
          span.k {{ $t('Glider') }}
          span.v(:title='flight.track.gliderType || ""')
            | {{ flight.track.gliderType || '<unknown>' }}
        .detail-row
          span.k {{ $t('Site') }}
          span.v(:title='siteTitle(flight) || ""')
            span.flag(v-if='flight.takeoff') {{ siteFlag(flight) }}
            | {{ siteText(flight) || '<unknown>' }}
        .detail-row
          span.k {{ $t('Date') }}
          span.v(:title='flight.track.t.length ? dateStr(flight.track.t[0]) : ""')
            | {{ flight.track.t.length ? dateStr(flight.track.t[0]) : '<unknown>' }}
        .detail-row
          span.k {{ $t('Start') }}
          span.v(:title='flight.track.t.length ? timeStr(flight.track.t[0]) + " UTC" : ""')
            | {{ flight.track.t.length ? timeStr(flight.track.t[0]) + ' UTC' : '<unknown>' }}
        .detail-row
          span.k {{ $t('End') }}
          span.v(:title='flight.track.t.length ? timeStr(flight.track.t[flight.track.t.length - 1]) + " UTC" : ""')
            | {{ flight.track.t.length ? timeStr(flight.track.t[flight.track.t.length - 1]) + ' UTC' : '<unknown>' }}
        .detail-row
          span.k {{ $t('Airtime') }}
          span.v(:title='durationStr(flight)') {{ durationStr(flight) || '<unknown>' }}

      //- Column 2: distance and score.
      .detail-col
        .detail-row
          span.k {{ $t('Points') }}
          span.v.score-line(:title='routeTitle(flight)')
            | {{ pointsStr(flight) }}
            img.type-icon(
              v-if='typeIcon(flight)',
              :src='typeIcon(flight)',
              :alt='typeLabel(flight)')
        .detail-row
          span.k {{ $t('Distance') }}
          span.v(:title='distanceKm(flight) + " km"') {{ distanceKm(flight) }} km
        .detail-row
          span.k {{ $t('Bonus') }}
          span.v(:title='bonusStr(flight)') {{ bonusStr(flight) }}
        .detail-row
          span.k {{ $t('Avg speed') }}
          span.v(:title='avgSpeed(flight)') {{ avgSpeed(flight) }}
        .detail-row
          span.k {{ $t('File') }}
          span.v(:title='flight.track.filename || ""')
            | {{ flight.track.filename || '<unknown>' }}

      //- Column 3: altitudes and vertical-speed extrema.
      .detail-col
        .detail-row
          span.k {{ $t('Max altitude') }}
          span.v(:title='maxAlt(flight)') {{ maxAlt(flight) }}
        .detail-row
          span.k {{ $t('Max alt. gain') }}
          span.v(:title='maxAltGain(flight)') {{ maxAltGain(flight) }}
        .detail-row
          span.k {{ $t('Max climb') }}
          span.v(:title='maxClimb(flight)') {{ maxClimb(flight) }}
        .detail-row
          span.k {{ $t('Max sink') }}
          span.v(:title='maxSink(flight)') {{ maxSink(flight) }}
        .detail-row
          span.k {{ $t('Comments') }}
          span.v(:title='comments(flight)') {{ comments(flight) }}
</template>


<style lang="stylus">
.detail-section
  flex-shrink 0
  margin 0

  .detail
    font-size 12px
    box-sizing border-box

    .detail-head
      display flex
      align-items center
      gap 6px
      margin-bottom 6px

      .swatch
        width 14px
        height 14px
        border-radius 2px
        flex-shrink 0

      .detail-title
        flex 1
        font-weight 600
        font-size 13px
        overflow hidden
        text-overflow ellipsis
        white-space nowrap

    // Three balanced columns, each grouping a logically related set
    // of fields. At narrower widths the column count steps down so
    // values aren't truncated to nothing.
    .detail-cols
      display grid
      grid-template-columns repeat(3, minmax(0, 1fr))
      gap 4px 18px

    .detail-col
      display flex
      flex-direction column
      gap 3px
      min-width 0

    .detail-row
      display flex
      gap 8px
      line-height 1.5
      min-width 0

      .k
        color #888
        flex 0 0 auto
        min-width 78px

      .v
        flex 1
        overflow hidden
        text-overflow ellipsis
        white-space nowrap

        &.score-line
          display flex
          align-items center
          gap 6px
          overflow visible

      .type-icon
        height calc(1.5em - 2px)
        width  calc(1.5em - 2px)
        flex-shrink 0

      .flag
        margin-right 5px

  @media (max-width: 900px)
    .detail-cols
      grid-template-columns repeat(2, minmax(0, 1fr))

  @media (max-width: 600px)
    .detail-cols
      grid-template-columns 1fr
</style>
