<script>
import {ChevronUp, ChevronDown} from 'lucide-vue-next'
import AltitudeChart  from './AltitudeChart.vue'
import ThermalsPanel  from './ThermalsPanel.vue'
import RoutePanel     from './RoutePanel.vue'
import GlidesPanel    from './GlidesPanel.vue'
import DivesPanel     from './DivesPanel.vue'
import WaypointsPanel from './WaypointsPanel.vue'


// Tabbed bottom panel. Each tab toggles its corresponding map layer
// (mutually exclusive — only the active tab's layer is shown). Owns
// the panel's collapse state and tab selection; delegates body
// rendering to per-tab components.
const TABS = [
  {id: 'altitude',  label: 'Altitude'},
  {id: 'route',     label: 'Route'},
  {id: 'thermals',  label: 'Thermals'},
  {id: 'glides',    label: 'Glides'},
  {id: 'dives',     label: 'Dives'},
]

export default {
  components: {
    ChevronUp, ChevronDown,
    AltitudeChart, ThermalsPanel, RoutePanel, GlidesPanel,
    DivesPanel, WaypointsPanel,
  },

  props: {
    flights:    {type: Array, required: true},
    selectedId: {default: null},
    collapsed:  Boolean,
    hoverTime:  {type: Number, default: null},
    activeTab:  {type: String, default: 'altitude'},
    selected:   {type: Object, required: true},  // {thermal, glide, dive, routeLeg, waypoint}
  },

  emits: ['hover', 'update:collapsed', 'update:activeTab',
          'update:selected',
          'zoom-to-fit', 'fly-to-item'],

  data() {
    return {TABS}
  },

  methods: {
    onHover(t)  {this.$emit('hover', t)},
    onZoom()    {this.$emit('zoom-to-fit')},
    setTab(tab) {this.$emit('update:activeTab', tab)},
    setSelected(kind, idx) {
      this.$emit('update:selected', {...this.selected, [kind]: idx})
    },
    flyTo(kind, idx) {
      this.$emit('fly-to-item', {kind, idx})
    },
  },
}
</script>


<template lang="pug">
.bottom-panel(:class='{collapsed}')
  .header
    .tabs
      button.tab(
        v-for='tab in TABS',
        :key='tab.id',
        :class='{active: activeTab == tab.id}',
        @click='setTab(tab.id)') {{ $t(tab.label) }}
    button.icon(
      :title='collapsed ? $t("Expand") : $t("Collapse")',
      @click='$emit("update:collapsed", !collapsed)')
      chevron-up(v-if='collapsed', :size='16')
      chevron-down(v-else, :size='16')
  .body(v-show='!collapsed')
    altitude-chart(
      v-show='activeTab == "altitude"',
      :flights='flights',
      :selected-id='selectedId',
      :hover-time='hoverTime',
      :active='activeTab == "altitude" && !collapsed',
      @hover='onHover',
      @zoom-to-fit='onZoom')
    .route-tab(v-show='activeTab == "route"')
      route-panel(
        :flights='flights',
        :selected-id='selectedId',
        :hover-time='hoverTime',
        :active='activeTab == "route" && !collapsed',
        :selected-index='selected.routeLeg',
        @update:selected-index='setSelected("routeLeg", $event)',
        @fly-to='flyTo("routeLeg", $event)')
      .divider
      waypoints-panel(
        :flights='flights',
        :selected-id='selectedId',
        :hover-time='hoverTime',
        :active='activeTab == "route" && !collapsed',
        :selected-index='selected.waypoint',
        @update:selected-index='setSelected("waypoint", $event)',
        @fly-to='flyTo("waypoint", $event)')
    thermals-panel(
      v-show='activeTab == "thermals"',
      :flights='flights',
      :selected-id='selectedId',
      :hover-time='hoverTime',
      :active='activeTab == "thermals" && !collapsed',
      :selected-index='selected.thermal',
      @update:selected-index='setSelected("thermal", $event)',
      @hover='onHover',
      @fly-to='flyTo("thermal", $event)')
    glides-panel(
      v-show='activeTab == "glides"',
      :flights='flights',
      :selected-id='selectedId',
      :hover-time='hoverTime',
      :active='activeTab == "glides" && !collapsed',
      :selected-index='selected.glide',
      @update:selected-index='setSelected("glide", $event)',
      @fly-to='flyTo("glide", $event)')
    dives-panel(
      v-show='activeTab == "dives"',
      :flights='flights',
      :selected-id='selectedId',
      :hover-time='hoverTime',
      :active='activeTab == "dives" && !collapsed',
      :selected-index='selected.dive',
      @update:selected-index='setSelected("dive", $event)',
      @fly-to='flyTo("dive", $event)')
</template>


<style lang="stylus">
.bottom-panel
  display flex
  flex-direction column
  background #181818
  border-top 1px solid #333
  flex-shrink 0
  height 220px

  &.collapsed
    height 24px

  .header
    display flex
    align-items center
    gap 4px
    padding 0 8px
    background #1f1f1f
    border-bottom 1px solid #333
    flex-shrink 0
    height 24px

    .tabs
      display flex
      gap 0
      flex 1
      height 100%

      .tab
        background transparent
        border none
        border-radius 0
        border-bottom 2px solid transparent
        padding 0 12px
        font-size 11px
        text-transform uppercase
        letter-spacing 0.5px
        color #888
        cursor pointer
        height 100%

        &:hover
          color #ccc

        &.active
          color #eee
          border-bottom-color #4af

  .body
    flex 1
    display flex
    min-height 0

    > *
      min-height 0

    .route-tab
      flex 1
      display flex
      min-width 0
      min-height 0
      background #1a1a1a

      // Each panel takes exactly half the width. A 1px right border on
      // the route half is the only separator between Route and Task.
      // Inner columns (header info, list, item info) are fixed-width;
      // any leftover space within a half stays the same dark
      // background as the item-info column so the trailing area reads
      // as part of the per-item info box rather than empty void.
      > .route-panel,
      > .waypoints-panel
        flex 1 1 0
        min-width 0
        min-height 0
        background #1a1a1a

      > .route-panel
        border-right 1px solid #333

      .divider
        display none

  button.icon
    background transparent
    border 1px solid transparent
    padding 2px 6px
    font-size 12px
    line-height 1
    color #aaa
    cursor pointer

    &:hover
      background #333
      color #eee
</style>
