<script>
import {shallowReactive} from 'vue'
import {MAP_PROVIDERS_LIST} from './components/GlobeViewer.vue'
import ViewerArea        from './components/ViewerArea.vue'
import BottomPanel       from './components/BottomPanel.vue'
import TrackControls     from './components/TrackControls.vue'
import AboutModal        from './components/modals/AboutModal.vue'
import GuideModal        from './components/modals/GuideModal.vue'
import SettingsModal     from './components/modals/SettingsModal.vue'
import LoadingModal      from './components/modals/LoadingModal.vue'
import ShareDialogModal  from './components/modals/ShareDialogModal.vue'

import {FlightCollection, SHARE_HASH_PREFIX} from './flights/flightCollection.js'
import {
  loadStr, saveStr, loadNum, saveNum, loadBool, saveBool, loadFromList,
} from './util/storage.js'


// Default values for the grouped state objects. Used by data() and by
// localStorage-backed initialisation. Also consumed by resetSettings()
// (Settings dialog "Reset to defaults" button).
const DEFAULT_DISPLAY = {
  shadow:         false,
  onlySelected:   true,
  onlyCores:      false,
  dot:            true,
  thermalTraces:  false,
  trailMode:      false,
  trailWindowS:   60,
}

const DEFAULT_COLORING = {primary: 'climb', scope: 'selected'}
const DEFAULT_MAP_TYPE = 'satellite'
const DEFAULT_FLIGHT_SORT = 'start'
const DEFAULT_THERMAL_MODEL = 'flow'


export default {
  components: {
    ViewerArea, BottomPanel, TrackControls,
    AboutModal, GuideModal, SettingsModal, LoadingModal, ShareDialogModal,
  },

  data() {
    // Singleton flight collection. shallowReactive so Vue tracks the
    // reactive refs inside it but doesn't deep-proxy the loaded flights
    // (Track has typed arrays).
    const flightCollection = shallowReactive(new FlightCollection())
    // Seed the active thermal model from localStorage. The watcher
    // below picks up subsequent changes for the viewer rebuild, toast,
    // and persistence.
    flightCollection.thermalModelName.value =
      loadStr('pg-viewer-thermal-model', DEFAULT_THERMAL_MODEL)

    return {
      flightCollection,

      // Grouped UI / layout / display state — each cluster bundles
      // related flags that are toggled together.
      ui: {
        aboutOpen:      false,
        // Opened by bootstrap() when the page loads with no share-hash
        // AND no flights restored from IndexedDB. Welcomes the user
        // with a brief feature tour and a primary dropzone.
        guideOpen:      false,
        settingsOpen:   false,
        // null | {state: 'uploading'} | {state: 'ok', url} | {state: 'error', msg}
        shareDialog:    null,
        // Collapse the side panel by default on narrow screens (mobile
        // portrait): it eats too much of the viewer area, and the user
        // can expand it via the strip handle once the guide is closed.
        collapsedSide:  typeof window != 'undefined'
                        && window.innerWidth <= 768,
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
        primary: loadStr('pg-viewer-primary-coloring', DEFAULT_COLORING.primary),
        scope:   loadStr('pg-viewer-coloring-scope',   DEFAULT_COLORING.scope),
      },

      // Flat top-level state — touched by many consumers; the .foo.bar
      // overhead would hurt more than help.
      mode2D:          false,
      flightSort:      DEFAULT_FLIGHT_SORT,
      hoverTime:       null,    // unix seconds; chart→viewer cursor sync
      // Active bottom-panel tab. Lifted from BottomPanel so the URL
      // writer can persist it across reloads.
      bottomTab:       'altitude',
      // Which 3D layer groups to show. Driven by the active bottom-
      // panel tab; BottomPanel emits @update:tab-layers when its tab
      // changes, with the initial value firing at mount.
      tabLayers:       {thermals: false, glides: false, dives: false,
                        route: false, waypoints: false},
      mapType:         loadFromList('pg-viewer-map', DEFAULT_MAP_TYPE,
                                    MAP_PROVIDERS_LIST),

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

    }
  },

  mounted() {
    document.addEventListener('keydown', this.onKeydown)
    // Ask the browser to mark this origin's storage as persistent so
    // the IGC store survives browser cleanup. Fire-and-forget; some
    // browsers grant silently, others may prompt or refuse.
    if (navigator.storage?.persist) navigator.storage.persist().catch(() => {})
    // Suppress URL writes during bootstrap + applyUrlState so initial
    // auto-selection (first flight gets selected) doesn't clobber the
    // params we're about to read.
    this._urlReady = false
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

    // Flights ordered for display per the user's chosen sort key. The
    // raw `flights` array preserves load order (which determines color
    // assignment); this is only used for child components.
    sortedFlights() { return this.flightCollection.sorted(this.flightSort) },

    selectedFlight() { return this.flightCollection.selectedFlight },

    // Single string capturing everything the URL encodes. The watcher
    // on this runs writeUrl() once per coalesced state change.
    urlSig() {
      const s = this.selected
      return [this.selectedFlightId, this.bottomTab,
              s.metricKind, s.thermal, s.glide, s.dive,
              s.routeLeg, s.waypoint].join('|')
    },
  },

  watch: {
    mapType(v)                  { saveStr ('pg-viewer-map',               v) },
    'coloring.primary'(v)       { saveStr ('pg-viewer-primary-coloring', v) },
    'coloring.scope'(v)         { saveStr ('pg-viewer-coloring-scope',   v) },
    'display.trailMode'(v)      { saveBool('pg-viewer-trail-mode',       v) },
    'display.trailWindowS'(v)   { saveNum ('pg-viewer-trail-window',     v) },
    'display.thermalTraces'(v)  { saveBool('pg-viewer-thermal-traces',   v) },
    'display.dot'(v)            { saveBool('pg-viewer-show-dot',         v) },

    // Active thermal model — rebuild the 3D thermal layers, show a
    // toast, and persist. FC.setThermalModel updates the ref after
    // aliasing each track's core* fields, so by the time we run the
    // tracks already reflect the new model.
    'flightCollection.thermalModelName.value'(name) {
      saveStr('pg-viewer-thermal-model', name)
      this.$refs.viewerArea?.rebuildThermals()
      this.$refs.viewerArea?.showMessage(`Thermal model: ${name}`)
    },

    // URL state — rewrite the query string whenever any addressable
    // selection changes. Aggregated into one watcher via urlSig so a
    // single string compare gates the work.
    urlSig() { this.writeUrl() },
  },

  methods: {
    // ---- flight collection façade ----

    async addFiles(files) { await this.flightCollection.addFiles(files) },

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
      // Apply ?track=…&tab=…&item=… from the URL after the flight set
      // is in place. Then unfreeze the URL writer.
      this.applyUrlState()
      await this.$nextTick()
      this._urlReady = true
      // No share-bundle to load and nothing restored from IndexedDB —
      // first-time visitor or empty store. Show the guide so they
      // know how to get started.
      if (!this.flights.length) this.ui.guideOpen = true
    },


    // ---- URL navigation state ----

    // Write ?track=…&tab=…&item=… reflecting the current selection.
    // Hash (#v1=…) is preserved untouched so share-links keep working.
    // Suppressed until after bootstrap so initial auto-select doesn't
    // overwrite incoming URL state.
    writeUrl() {
      if (!this._urlReady) return
      const params = new URLSearchParams()
      if (this.selectedFlightId != null)
        params.set('track', String(this.selectedFlightId))
      if (this.bottomTab != 'altitude')
        params.set('tab', this.bottomTab)
      const item = this.urlItem()
      if (item) params.set('item', item)
      const search = params.toString()
      const url = location.pathname +
                  (search ? '?' + search : '') +
                  location.hash
      history.replaceState(null, '', url)
    },

    // Encode the active selection (for the current tab) as
    // '<kind>-<idx>'. Altitude tab and unset selections return null.
    urlItem() {
      const s = this.selected
      if (this.bottomTab == 'metrics' && s.metricKind
          && 0 <= s[s.metricKind])
        return `${s.metricKind}-${s[s.metricKind]}`
      if (this.bottomTab == 'route' && 0 <= s.routeLeg)
        return `leg-${s.routeLeg}`
      if (this.bottomTab == 'task'  && 0 <= s.waypoint)
        return `waypoint-${s.waypoint}`
      return null
    },

    // Inverse of writeUrl: read URL params and apply selection + tab +
    // fly-to. Called once after bootstrap completes.
    applyUrlState() {
      const params = new URLSearchParams(location.search)
      const trackStr = params.get('track')
      const tabStr   = params.get('tab')
      const itemStr  = params.get('item')

      if (trackStr) {
        const id = parseInt(trackStr, 10)
        if (Number.isFinite(id) &&
            this.flights.some(f => f.id == id))
          this.flightCollection.select(id)
      }
      if (tabStr && ['track','altitude','metrics','route','task'].indexOf(tabStr) >= 0)
        this.bottomTab = tabStr

      if (!itemStr) return
      const dash = itemStr.lastIndexOf('-')
      if (dash < 0) return
      const kind = itemStr.slice(0, dash)
      const idx  = parseInt(itemStr.slice(dash + 1), 10)
      if (!Number.isFinite(idx) || idx < 0) return

      // Map URL kind → `selected` field name.
      const selKey = kind == 'leg' ? 'routeLeg' : kind
      const isMetric = ['thermal', 'glide', 'dive'].indexOf(kind) >= 0
      const patch = {...this.selected, [selKey]: idx}
      if (isMetric) patch.metricKind = kind
      this.selected = patch

      // Fly the camera. Use the renderer's own kind keys (routeLeg for
      // 'leg', waypoint for 'waypoint').
      this.$nextTick(() => this.flyToItem(selKey, idx))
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


    // ---- settings reset ----

    // Restore everything reachable from the Settings dialog to its
    // factory defaults: display flags, coloring, map provider, sort
    // order, thermal model. Watchers persist the new values to
    // localStorage. Does not touch the loaded flight list, the camera,
    // collapse states, or UI panels.
    resetSettings() {
      Object.assign(this.display, DEFAULT_DISPLAY)
      Object.assign(this.coloring, DEFAULT_COLORING)
      this.mapType    = DEFAULT_MAP_TYPE
      this.flightSort = DEFAULT_FLIGHT_SORT
      this.flightCollection.setThermalModel(DEFAULT_THERMAL_MODEL)
    },


    // ---- viewer dispatch ----

    zoomToHover() { this.$refs.viewerArea?.flyToHover() },

    // Forward to the viewer's own kind→method dispatch.
    flyToItem(kind, idx) {
      this.$refs.viewerArea?.flyToItem(this.selectedFlight, kind, idx)
    },


    // ---- keyboard ----

    onKeydown(e) {
      const tgt = e.target && e.target.tagName
      if (tgt == 'INPUT' || tgt == 'TEXTAREA' || tgt == 'SELECT') return
      if (e.target && e.target.isContentEditable) return

      // 1..9: select Nth available thermal model.
      if ('1' <= e.key && e.key <= '9') {
        if (this.flightCollection.setThermalModelNum(parseInt(e.key, 10)))
          e.preventDefault()
        return
      }

      if (e.key == 'c' || e.key == 'C') {
        this.display.onlyCores = !this.display.onlyCores
        e.preventDefault()
        return
      }
      if (e.key == 'd' || e.key == 'D') {
        this.display.dot = !this.display.dot
        e.preventDefault()
        return
      }
      if (e.key == 't' || e.key == 'T') {
        this.display.thermalTraces = !this.display.thermalTraces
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

      // Arrow keys are dispatched by the bottom panel: ArrowUp/Down
      // step the active panel's rows; ArrowLeft/Right emit `orbit`
      // when the metrics tab is active (handled below).
      const bp = this.$refs.bottomPanel
      if (!bp) return
      if (e.key == 'ArrowUp' || e.key == 'ArrowDown') {
        bp.step(e.key == 'ArrowUp' ? 1 : -1)
        e.preventDefault()
      } else if (e.key == 'ArrowLeft' || e.key == 'ArrowRight') {
        bp.orbit(e.key == 'ArrowLeft' ? 1 : -1)
        e.preventDefault()
      }
    },


  },
}
</script>


<template lang="pug">
.app
  .main
    track-controls(
      v-model:collapsed='ui.collapsedSide',
      :flights='sortedFlights',
      :selected-id='selectedFlightId',
      :parse-errors='parseErrors',
      @files='addFiles',
      @select='selectFlight',
      @toggle-hidden='toggleHidden',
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
      :mode2-d='mode2D',
      :map-type='mapType',
      @update:mode2-d='mode2D = $event',
      @terrain-ready='onTerrainReady',
      @item-clicked='$refs.bottomPanel?.onItemClicked($event)',
      @item-double-clicked='$refs.bottomPanel?.onItemDoubleClicked($event)',
      @open-settings='ui.settingsOpen = true',
      @open-about='ui.aboutOpen = true')


  bottom-panel.chart(
    ref='bottomPanel',
    :flights='sortedFlights',
    :selected-id='selectedFlightId',
    :collapsed='ui.collapsedChart',
    :hover-time='hoverTime',
    :selected='selected',
    :thermal-model='flightCollection.thermalModelName.value',
    v-model:tab='bottomTab',
    @update:collapsed='ui.collapsedChart = $event',
    @update:tab-layers='tabLayers = $event',
    @update:selected='selected = $event',
    @hover='hoverTime = $event',
    @zoom-to-fit='zoomToHover',
    @fly-to-item='flyToItem($event.kind, $event.idx)',
    @orbit='$refs.viewerArea?.orbitBy($event)')

  about-modal(
    v-if='ui.aboutOpen',
    @close='ui.aboutOpen = false')

  guide-modal(
    v-if='ui.guideOpen',
    @files='addFiles($event); ui.guideOpen = false',
    @close='ui.guideOpen = false')

  settings-modal(
    v-if='ui.settingsOpen',
    :display='display',
    :coloring='coloring',
    v-model:flight-sort='flightSort',
    v-model:map-type='mapType',
    :thermal-model='flightCollection.thermalModelName.value',
    @update:thermal-model='flightCollection.setThermalModel($event)',
    :available-thermal-models='flightCollection.availableThermalModels()',
    @reset='resetSettings',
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
    // Anchor the floating side panel to this row.
    position relative
</style>
