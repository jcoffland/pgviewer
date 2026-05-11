<script>
import {ChevronUp, ChevronDown} from 'lucide-vue-next'
import AltitudeChart  from './AltitudeChart.vue'
import MetricsPanel   from './MetricsPanel.vue'
import RoutePanel     from './RoutePanel.vue'
import WaypointsPanel from './WaypointsPanel.vue'


// Tabbed bottom panel. Each tab toggles its corresponding map layer
// (mutually exclusive — only the active tab's layer is shown). Owns
// the panel's collapse state and tab selection; delegates body
// rendering to per-tab components.
const TABS = [
  {id: 'altitude', label: 'Altitude'},
  {id: 'metrics',  label: 'Analysis'},
  {id: 'route',    label: 'Route'},
  {id: 'task',     label: 'Task'},
]

export default {
  components: {
    ChevronUp, ChevronDown,
    AltitudeChart, MetricsPanel, RoutePanel, WaypointsPanel,
  },

  props: {
    flights:      {type: Array, required: true},
    selectedId:   {default: null},
    collapsed:    Boolean,
    hoverTime:    {type: Number, default: null},
    activeTab:    {type: String, default: 'altitude'},
    selected:     {type: Object, required: true},
    thermalModel: {type: String, default: ''},
  },

  emits: ['hover', 'update:collapsed', 'update:activeTab',
          'update:selected',
          'zoom-to-fit', 'fly-to-item'],

  data() {
    return {TABS}
  },

  watch: {
    visibleTabs: {
      immediate: true,
      handler(tabs) {
        // If the previously-active tab vanished (e.g. switched to a
        // flight without a declared task while the Task tab was
        // active), fall back to Altitude. Altitude is always present.
        if (!tabs.some(t => t.id == this.activeTab))
          this.$emit('update:activeTab', 'altitude')
      },
    },
  },

  computed: {
    selectedFlight() {
      if (this.selectedId == null) return null
      return this.flights.find(f => f.id == this.selectedId) || null
    },

    // Task tab is shown only when the IGC declaration has interior
    // turnpoints (the first/last C-records are takeoff/landing
    // bookends). Without any declared task there's nothing to show
    // so the tab is hidden — keeps the tab strip uncluttered for
    // flights without a registered task.
    hasTask() {
      const decl = this.selectedFlight?.track?.declaration
      if (!decl || !decl.tps || decl.tps.length < 3) return false
      const isNull = c => c.lat == 0 && c.lon == 0
      return decl.tps.slice(1, -1).some(tp => !isNull(tp.coord))
    },

    visibleTabs() {
      return TABS.filter(t => t.id != 'task' || this.hasTask)
    },
  },

  methods: {
    onHover(t)  {this.$emit('hover', t)},
    onZoom()    {this.$emit('zoom-to-fit')},
    setTab(tab) {this.$emit('update:activeTab', tab)},
    setSelected(kind, idx) {
      this.$emit('update:selected', {...this.selected, [kind]: idx})
    },
    setSelectedMulti(patch) {
      this.$emit('update:selected', {...this.selected, ...patch})
    },
    flyTo(kind, idx) {
      this.$emit('fly-to-item', {kind, idx})
    },
    stepMetric(delta) {this.$refs.metricsPanel?.step(delta)},
    stepRoute(delta)  {this.$refs.routePanel?.step(delta)},
    stepTask(delta)   {this.$refs.taskPanel?.step(delta)},
  },
}
</script>


<template lang="pug">
.bottom-panel(:class='{collapsed}')
  .header
    .tabs
      button.tab(
        v-for='tab in visibleTabs',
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
    route-panel(
      v-show='activeTab == "route"',
      ref='routePanel',
      :flights='flights',
      :selected-id='selectedId',
      :hover-time='hoverTime',
      :active='activeTab == "route" && !collapsed',
      :selected-index='selected.routeLeg',
      @update:selected-index='setSelected("routeLeg", $event)',
      @fly-to='flyTo("routeLeg", $event)')
    waypoints-panel(
      v-show='activeTab == "task"',
      ref='taskPanel',
      :flights='flights',
      :selected-id='selectedId',
      :hover-time='hoverTime',
      :active='activeTab == "task" && !collapsed',
      :selected-index='selected.waypoint',
      @update:selected-index='setSelected("waypoint", $event)',
      @fly-to='flyTo("waypoint", $event)')
    metrics-panel(
      ref='metricsPanel',
      v-show='activeTab == "metrics"',
      :flights='flights',
      :selected-id='selectedId',
      :hover-time='hoverTime',
      :active='activeTab == "metrics" && !collapsed',
      :selected='selected',
      :thermal-model='thermalModel',
      @update:selected='setSelectedMulti($event)',
      @hover='onHover',
      @fly-to='flyTo($event.kind, $event.idx)')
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
