<script>
import {shallowReactive} from 'vue'
import {MAP_PROVIDERS, MAP_PROVIDERS_LIST}
  from './components/GlobeViewer.vue'
import ViewerArea        from './components/ViewerArea.vue'
import BottomPanel       from './components/BottomPanel.vue'
import TrackControls     from './components/TrackControls.vue'
import AboutModal        from './components/modals/AboutModal.vue'
import SettingsModal     from './components/modals/SettingsModal.vue'
import LoadingModal      from './components/modals/LoadingModal.vue'
import ShareDialogModal  from './components/modals/ShareDialogModal.vue'
import {COLORINGS}       from './igc/colorings.js'

import {FlightCollection, SHARE_HASH_PREFIX} from './flights/flightCollection.js'
import {
  loadStr, saveStr, loadNum, saveNum, loadBool, saveBool, loadFromList,
} from './util/storage.js'


// Map a 3D layer kind to the bottom-panel tab that owns it. Drives
// "click on a 3D thermal/glide/etc. → switch tab + select the row".
const KIND_TO_TAB = {
  thermal:  'metrics',
  glide:    'metrics',
  dive:     'metrics',
  routeLeg: 'route',
  waypoint: 'task',
}


// Default values for the grouped state objects. Used by data() and by
// localStorage-backed initialisation.
const DEFAULT_DISPLAY = {
  shadow:         false,
  onlySelected:   true,
  onlyCores:      false,
  dot:            true,
  thermalTraces:  false,
  trailMode:      false,
  trailWindowS:   60,
}


export default {
  components: {
    ViewerArea, BottomPanel, TrackControls,
    AboutModal, SettingsModal, LoadingModal, ShareDialogModal,
  },

  data() {
    // Singleton flight collection. shallowReactive so Vue tracks the
    // reactive refs inside it but doesn't deep-proxy the loaded flights
    // (Track has typed arrays).
    const flightCollection = shallowReactive(new FlightCollection())

    return {
      flightCollection,

      // Grouped UI / layout / display state — each cluster bundles
      // related flags that are toggled together.
      ui: {
        aboutOpen:      false,
        settingsOpen:   false,
        // null | {state: 'uploading'} | {state: 'ok', url} | {state: 'error', msg}
        shareDialog:    null,
        collapsedSide:  false,
        collapsedChart: false,
      },

      display: {
        shadow:        DEFAULT_DISPLAY.shadow,
        onlySelected:  DEFAULT_DISPLAY.onlySelected,
        onlyCores:     DEFAULT_DISPLAY.onlyCores,
        dot:           loadBool('pg-viewer-show-dot',         DEFAULT_DISPLAY.dot),
        thermalTraces: loadBool('pg-viewer-thermal-traces',   DEFAULT_DISPLAY.thermalTraces),
        trailMode:     loadBool('pg-viewer-trail-mode',       DEFAULT_DISPLAY.trailMode),
        trailWindowS:  loadNum ('pg-viewer-trail-window',     DEFAULT_DISPLAY.trailWindowS),
      },

      coloring: {
        primary: loadStr('pg-viewer-primary-coloring', 'climb'),
        scope:   loadStr('pg-viewer-coloring-scope',   'selected'),
      },

      // Flat top-level state — touched by many consumers; the .foo.bar
      // overhead would hurt more than help.
      mode2D:          false,
      flightSort:      'start',
      hoverTime:       null,    // unix seconds; chart→viewer cursor sync
      activeBottomTab: 'altitude',
      mapType:         loadFromList('pg-viewer-map', 'satellite', MAP_PROVIDERS_LIST),
      thermalModel:    loadStr('pg-viewer-thermal-model', 'ekf'),

      // Selected item index per layer kind; rows in the corresponding
      // bottom-panel tab and color-highlights in the 3D view both read
      // from these. metricKind == null means no metric is currently
      // active in the unified Metrics list.
      selected: {
        thermal:    -1,
        glide:      -1,
        dive:       -1,
        routeLeg:   -1,
        waypoint:   -1,
        metricKind: null,
      },

      // Static reference data passed through to child components.
      colorings:          COLORINGS,
      MAP_PROVIDERS,
      MAP_PROVIDERS_LIST,
    }
  },

  mounted() {
    document.addEventListener('keydown', this.onKeydown)
    // Ask the browser to mark this origin's storage as persistent so
    // the IGC store survives browser cleanup. Fire-and-forget; some
    // browsers grant silently, others may prompt or refuse.
    if (navigator.storage?.persist) navigator.storage.persist().catch(() => {})
    this.bootstrap()
  },

  beforeUnmount() {
    document.removeEventListener('keydown', this.onKeydown)
  },

  computed: {
    // Reactive accessors into the flight collection's refs. Keeps the
    // template tidy: `flights` rather than `flightCollection.flights.value`.
    flights()          { return this.flightCollection.flights.value },
    parseErrors()      { return this.flightCollection.parseErrors.value },
    loadingShare()     { return this.flightCollection.loadingShare.value },
    loadingFiles()     { return this.flightCollection.loadingFiles.value },
    selectedFlightId() { return this.flightCollection.selectedFlightId.value },

    // Map layers driven by which bottom-panel tab is active. Mutually
    // exclusive: only the active tab's layer group is shown. The
    // Altitude tab has no associated layer (all false).
    tabLayers() {
      const t = this.activeBottomTab
      return {
        thermals:  t == 'metrics',
        glides:    t == 'metrics',
        dives:     t == 'metrics',
        route:     t == 'route',
        waypoints: t == 'task',
      }
    },

    // Flights ordered for display per the user's chosen sort key. The
    // raw `flights` array preserves load order (which determines color
    // assignment); this is only used for child components.
    sortedFlights() { return this.flightCollection.sorted(this.flightSort) },

    availableThermalModels() {
      return this.flightCollection.availableThermalModels()
    },

    selectedFlight() { return this.flightCollection.selectedFlight },
  },

  watch: {
    mapType(v)                  { saveStr ('pg-viewer-map',               v) },
    thermalModel(v)             {
      saveStr('pg-viewer-thermal-model', v)
      this.applyThermalModel()
    },
    'coloring.primary'(v)       { saveStr ('pg-viewer-primary-coloring', v) },
    'coloring.scope'(v)         { saveStr ('pg-viewer-coloring-scope',   v) },
    'display.trailMode'(v)      { saveBool('pg-viewer-trail-mode',       v) },
    'display.trailWindowS'(v)   { saveNum ('pg-viewer-trail-window',     v) },
    'display.thermalTraces'(v)  { saveBool('pg-viewer-thermal-traces',   v) },
    'display.dot'(v)            { saveBool('pg-viewer-show-dot',         v) },
  },

  methods: {
    // ---- flight collection façade ----

    // Re-alias each flight's core* fields to the active model variant,
    // then trigger a viewer rebuild. Also picks a fallback when the
    // current model name is no longer present in any loaded flight.
    applyThermalModel() {
      const avail = this.availableThermalModels
      if (avail.length && avail.indexOf(this.thermalModel) == -1) {
        this.thermalModel = avail[0]   // triggers the watcher
        return
      }
      this.flightCollection.applyThermalModel(this.thermalModel)
      this.$refs.viewerArea?.rebuildThermals()
    },

    async addFiles(files) {
      await this.flightCollection.addFiles(files)
      // New flights may declare a model we didn't have before.
      this.applyThermalModel()
    },

    selectFlight(id) { this.flightCollection.select(id) },

    toggleHidden(id) { this.flightCollection.toggleHidden(id) },

    removeFlight(id) { this.flightCollection.remove(id) },

    clearFlights() { this.flightCollection.clear() },

    onTerrainReady({id, heights}) {
      this.flightCollection.patch(id, {terrainHeights: heights})
    },


    // ---- bootstrap (share-bundle hash, else IndexedDB restore) ----

    async bootstrap() {
      const hash = window.location.hash || ''
      if (hash.startsWith(SHARE_HASH_PREFIX)) {
        await this.flightCollection.loadFromShare(
          hash.slice(SHARE_HASH_PREFIX.length))
      } else {
        await this.flightCollection.loadFromStore()
      }
      this.applyThermalModel()
    },


    // ---- share dialog ----

    async createShareLink() {
      if (!this.flights.length) return
      this.ui.shareDialog = {state: 'uploading'}
      try {
        const url = await this.flightCollection.createShareLink()
        this.ui.shareDialog = {state: 'ok', url}
      } catch (e) {
        this.ui.shareDialog = {state: 'error', msg: e.message}
      }
    },

    async copyShareLink() {
      if (this.ui.shareDialog?.state != 'ok') return
      try {
        await navigator.clipboard.writeText(this.ui.shareDialog.url)
        this.ui.shareDialog = {...this.ui.shareDialog, copied: true}
      } catch {}
    },

    dismissShareDialog() { this.ui.shareDialog = null },


    // ---- viewer dispatch ----

    zoomToHover() { this.$refs.viewerArea?.flyToHover() },

    // Forward to the viewer's own kind→method dispatch.
    flyToItem(kind, idx) {
      this.$refs.viewerArea?.flyToItem(this.selectedFlight, kind, idx)
    },


    // ---- 3D-item selection routing ----

    onItemClicked({kind, idx}) {
      const tab = KIND_TO_TAB[kind]
      if (!tab) return
      this.activeBottomTab = tab
      const isMetric = kind == 'thermal' || kind == 'glide' || kind == 'dive'
      // Re-clicking the currently active metric deselects (toggle).
      if (isMetric && this.selected.metricKind == kind
          && this.selected[kind] == idx) {
        this.selected.metricKind = null
        return
      }
      this.selected[kind] = idx
      if (isMetric) this.selected.metricKind = kind
    },

    onItemDoubleClicked({kind, idx}) {
      // Always-select (no toggle) on double-click — the action is
      // explicitly "go look at this thing", not a toggle.
      const tab = KIND_TO_TAB[kind]
      if (tab) this.activeBottomTab = tab
      this.selected[kind] = idx
      if (kind == 'thermal' || kind == 'glide' || kind == 'dive')
        this.selected.metricKind = kind
      this.flyToItem(kind, idx)
    },


    // ---- keyboard ----

    onKeydown(e) {
      const tgt = e.target && e.target.tagName
      if (tgt == 'INPUT' || tgt == 'TEXTAREA' || tgt == 'SELECT') return
      if (e.target && e.target.isContentEditable) return

      // 1..9: select Nth available thermal model.
      if ('1' <= e.key && e.key <= '9') {
        const list = this.availableThermalModels
        const idx  = parseInt(e.key, 10) - 1
        if (idx < list.length) {
          this.thermalModel = list[idx]
          e.preventDefault()
        }
        return
      }

      if (e.key == 't' || e.key == 'T') {
        this.display.onlyCores = !this.display.onlyCores
        e.preventDefault()
        return
      }
      if (e.key == 'o' || e.key == 'O') {
        this.display.onlySelected = !this.display.onlySelected
        e.preventDefault()
        return
      }
      if (e.key == 's' || e.key == 'S') {
        this.display.shadow = !this.display.shadow
        e.preventDefault()
        return
      }

      const tab = this.activeBottomTab
      if (tab != 'metrics' && tab != 'route' && tab != 'task') return
      const ARROW_ORBIT_RAD = 15 * Math.PI / 180
      if (e.key == 'ArrowLeft' && tab == 'metrics') {
        this.$refs.viewerArea?.orbitBy(ARROW_ORBIT_RAD)
        e.preventDefault()
      } else if (e.key == 'ArrowRight' && tab == 'metrics') {
        this.$refs.viewerArea?.orbitBy(-ARROW_ORBIT_RAD)
        e.preventDefault()
      } else if (e.key == 'ArrowUp' || e.key == 'ArrowDown') {
        const delta = e.key == 'ArrowUp' ? 1 : -1
        if (tab == 'metrics')    this.$refs.bottomPanel?.stepMetric(delta)
        else if (tab == 'route') this.$refs.bottomPanel?.stepRoute(delta)
        else                     this.$refs.bottomPanel?.stepTask(delta)
        e.preventDefault()
      }
    },


  },
}
</script>


<template lang="pug">
.app
  .main
    track-controls.controls(
      :flights='sortedFlights',
      :selected-id='selectedFlightId',
      :collapsed='ui.collapsedSide',
      :parse-errors='parseErrors',
      :thermal-model='thermalModel',
      @files='addFiles',
      @select='selectFlight',
      @toggle-hidden='toggleHidden',
      @update:collapsed='ui.collapsedSide = $event',
      @share='createShareLink',
      @clear='clearFlights',
      @remove='removeFlight')

    viewer-area(
      ref='viewerArea',
      :flights='sortedFlights',
      :selected-id='selectedFlightId',
      :selected='selected',
      :display='display',
      :coloring='coloring',
      :tab-layers='tabLayers',
      :hover-time='hoverTime',
      :show-empty='!loadingShare',
      :mode2-d='mode2D',
      :map-type='mapType',
      @update:mode2-d='mode2D = $event',
      @terrain-ready='onTerrainReady',
      @item-clicked='onItemClicked',
      @item-double-clicked='onItemDoubleClicked',
      @open-settings='ui.settingsOpen = true',
      @open-about='ui.aboutOpen = true')


  bottom-panel.chart(
    ref='bottomPanel',
    :flights='sortedFlights',
    :selected-id='selectedFlightId',
    :collapsed='ui.collapsedChart',
    :hover-time='hoverTime',
    :active-tab='activeBottomTab',
    :selected='selected',
    :thermal-model='thermalModel',
    @update:collapsed='ui.collapsedChart = $event',
    @update:active-tab='activeBottomTab = $event',
    @update:selected='selected = $event',
    @hover='hoverTime = $event',
    @zoom-to-fit='zoomToHover',
    @fly-to-item='flyToItem($event.kind, $event.idx)')

  about-modal(
    v-if='ui.aboutOpen',
    @close='ui.aboutOpen = false')

  settings-modal(
    v-if='ui.settingsOpen',
    :display='display',
    :coloring='coloring',
    v-model:flight-sort='flightSort',
    v-model:map-type='mapType',
    v-model:thermal-model='thermalModel',
    :available-thermal-models='availableThermalModels',
    :colorings='colorings',
    :map-providers='MAP_PROVIDERS',
    :map-providers-list='MAP_PROVIDERS_LIST',
    @close='ui.settingsOpen = false')

  loading-modal(
    v-if='loadingShare || loadingFiles',
    :text='$t("Loading flights…")')

  share-dialog-modal(
    :state='ui.shareDialog',
    @copy='copyShareLink',
    @dismiss='dismissShareDialog')
</template>


<style lang="stylus">
.app
  display flex
  flex-direction column
  height 100%

  .main
    flex 1
    display flex
    min-height 0
</style>
