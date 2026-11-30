<script>
import {ChevronUp, ChevronDown} from 'lucide-vue-next'
import AltitudeChart  from './AltitudeChart.vue'
import MetricsPanel   from './MetricsPanel.vue'
import RoutePanel     from './RoutePanel.vue'
import WaypointsPanel from './WaypointsPanel.vue'
import TrackDetail    from './TrackDetail.vue'


// Tabbed bottom panel. Each tab toggles its corresponding map layer
// (mutually exclusive — only the active tab's layer is shown). Owns
// the panel's collapse state and the active tab; delegates body
// rendering to per-tab components.
const TABS = [
  {id: 'track',    label: 'Track'},
  {id: 'altitude', label: 'Altitude'},
  {id: 'metrics',  label: 'Analysis'},
  {id: 'route',    label: 'Route'},
  {id: 'task',     label: 'Task'},
]


// Active tab → which 3D layer groups the viewer should show. Mutually
// exclusive (only the active tab's layers are visible); the Track and
// Altitude tabs have no associated layer.
const TAB_LAYERS = {
  track:    {thermals: false, glides: false, dives: false, route: false, waypoints: false},
  altitude: {thermals: false, glides: false, dives: false, route: false, waypoints: false},
  metrics:  {thermals: true,  glides: true,  dives: true,  route: false, waypoints: false},
  route:    {thermals: false, glides: false, dives: false, route: true,  waypoints: false},
  task:     {thermals: false, glides: false, dives: false, route: false, waypoints: true},
}


// 3D-layer-item kind → bottom-panel tab that owns it. Used by
// switchToTabFor(kind) when the user clicks a thermal/glide/dive/leg/
// waypoint in the 3D view: we activate the corresponding tab so the
// row context updates alongside the camera framing.
const KIND_TO_TAB = {
  thermal:  'metrics',
  glide:    'metrics',
  dive:     'metrics',
  routeLeg: 'route',
  waypoint: 'task',
}


// Kinds that live under the unified Metrics tab. Clicking one of these
// in the 3D view updates `selected.metricKind` so MetricsPanel knows
// which list to highlight.
const METRIC_KINDS = ['thermal', 'glide', 'dive']


// Arrow-key orbit amount when in the metrics tab.
const ARROW_ORBIT_RAD = 15 * Math.PI / 180

export default {
  components: {
    ChevronUp, ChevronDown,
    AltitudeChart, MetricsPanel, RoutePanel, WaypointsPanel, TrackDetail,
  },

  props: {
    flights:      {type: Array, required: true},
    selectedId:   {default: null},
    collapsed:    Boolean,
    hoverTime:    {type: Number, default: null},
    selected:     {type: Object, required: true},
    thermalModel: {type: String, default: ''},
    // v-model:tab — currently-active bottom-panel tab id
    // ('altitude' | 'metrics' | 'route' | 'task'). Lifted into the
    // parent so URL state can reflect it.
    tab:          {type: String, default: 'altitude'},
  },

  emits: ['hover', 'update:collapsed', 'update:tab', 'update:tabLayers',
          'update:selected',
          'zoom-to-fit', 'fly-to-item', 'orbit'],

  data() {
    return {TABS}
  },

  watch: {
    visibleTabs: {
      immediate: true,
      handler(tabs) {
        // If the active tab vanished (e.g. switched to a flight with
        // no declared task while the Task tab was active), fall back
        // to Altitude. Altitude is always present.
        if (!tabs.some(t => t.id == this.activeTab))
          this.$emit('update:tab', 'altitude')
      },
    },
    // Emit the layer-visibility patch every time the active tab
    // changes (and once at mount via immediate=true). Parent forwards
    // it to ViewerArea as `tab-layers`.
    activeTab: {
      immediate: true,
      handler(t) { this.$emit('update:tabLayers', TAB_LAYERS[t]) },
    },
  },

  computed: {
    activeTab() { return this.tab },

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
    setTab(tab) {
      this.$emit('update:tab', tab)
      // Clicking a tab while the panel is collapsed expands it —
      // otherwise the user would just see the active tab indicator
      // change with no visible body.
      if (this.collapsed) this.$emit('update:collapsed', false)
    },

    setSelected(kind, idx) {
      this.$emit('update:selected', {...this.selected, [kind]: idx})
    },
    setSelectedMulti(patch) {
      this.$emit('update:selected', {...this.selected, ...patch})
    },
    flyTo(kind, idx) {
      this.$emit('fly-to-item', {kind, idx})
    },

    // Switch to the tab that owns the given 3D-item kind. No-op for
    // kinds without a tab association.
    switchToTabFor(kind) {
      const tab = KIND_TO_TAB[kind]
      if (tab) this.$emit('update:tab', tab)
    },

    // 3D-view click on an indexed item. Forwarded by the parent from
    // ViewerArea's `item-clicked`. Switches to the owning tab and
    // updates the selection; for metric kinds, re-clicking the active
    // item toggles its `metricKind` off (the "show only selected"
    // hide-others mode falls back to "show all").
    onItemClicked({kind, idx}) {
      if (!KIND_TO_TAB[kind]) return
      this.switchToTabFor(kind)
      const isMetric = METRIC_KINDS.indexOf(kind) >= 0
      if (isMetric && this.selected.metricKind == kind
          && this.selected[kind] == idx) {
        this.$emit('update:selected', {...this.selected, metricKind: null})
        return
      }
      const next = {...this.selected, [kind]: idx}
      if (isMetric) next.metricKind = kind
      this.$emit('update:selected', next)
    },

    // 3D-view double-click on an indexed item. Always select (no
    // toggle) and request a fly-to.
    onItemDoubleClicked({kind, idx}) {
      this.switchToTabFor(kind)
      const next = {...this.selected, [kind]: idx}
      if (METRIC_KINDS.indexOf(kind) >= 0) next.metricKind = kind
      this.$emit('update:selected', next)
      this.$emit('fly-to-item', {kind, idx})
    },

    // ArrowUp/Down dispatcher: steps within whichever panel owns the
    // active tab. No-op on the Altitude tab.
    step(delta) {
      if (this.activeTab == 'metrics') this.$refs.metricsPanel?.step(delta)
      else if (this.activeTab == 'route') this.$refs.routePanel?.step(delta)
      else if (this.activeTab == 'task')  this.$refs.taskPanel?.step(delta)
    },

    // ArrowLeft/Right dispatcher: in the metrics tab, emit `orbit` so
    // the parent can rotate the 3D view. Otherwise no-op.
    //   sign: +1 for left arrow (orbit clockwise), -1 for right.
    orbit(sign) {
      if (this.activeTab != 'metrics') return
      this.$emit('orbit', sign * ARROW_ORBIT_RAD)
    },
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
    .track-tab(v-show='activeTab == "track"')
      .empty(v-if='!selectedFlight') {{ $t('Select a track') }}
      track-detail(v-else, :flight='selectedFlight')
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

    .track-tab
      flex 1
      overflow auto
      padding 6px 8px           // match MetricsPanel .info / .legend

      .empty
        margin auto
        color #555
        font-size 12px
        align-self center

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
