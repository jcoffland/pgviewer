<script>
import {markRaw}      from 'vue'
import GlobeViewer, {MAP_PROVIDERS, MAP_PROVIDERS_LIST}
  from './components/GlobeViewer.vue'
import BottomPanel    from './components/BottomPanel.vue'
import TrackControls  from './components/TrackControls.vue'
import {loadInWorker} from './igc/parsePool.js'
import {Track}        from './igc/track.js'
import {COLORINGS}    from './igc/colorings.js'
import {pack, unpack} from './share/bundle.js'
import {uploadBlob, fetchById} from './share/backend.js'
import * as igcStore   from './util/igcStore.js'
import {sha256Hex}     from './util/hash.js'
import {LANGUAGES, setLang}    from './i18n/index.js'
import {Maximize, Minimize, Crosshair, Settings, Info}
  from 'lucide-vue-next'


// Map a 3D layer kind to the bottom-panel tab that owns it. Drives
// "click on a 3D thermal/glide/etc. → switch tab + select the row".
const KIND_TO_TAB = {
  thermal:  'metrics',
  glide:    'metrics',
  dive:     'metrics',
  routeLeg: 'route',
  waypoint: 'task',
}


// Hash prefix for the share URL. Bumping this lets us evolve the format.
const SHARE_HASH_PREFIX = '#v1='


// Per-flight color cycle.
// Glasbey-derived palette of 28 maximum-contrast categorical colors;
// black, white, and grays excluded.
const FLIGHT_COLORS = [
  '#DA0007', '#8D39FF', '#018607', '#00AEC9', '#9AFD04', '#FF7FD2', '#6E004E',
  '#FFA827', '#010099', '#887169', '#00493D', '#4F2500', '#00FED1', '#BEB8FF',
  '#96B579', '#C300BB', '#1D67A4', '#230040', '#DFB3B4', '#FEF58E', '#4F425C',
  '#A57D01', '#FC7464', '#3A836F', '#830005', '#A37CB5', '#2C4F00', '#A0E2FF',
]


export default {
  components: {
    GlobeViewer, BottomPanel, TrackControls,
    Maximize, Minimize, Crosshair, Settings, Info,
  },

  data() {
    return {
      flights:           [],
      showShadow:        false,
      // When true, the 3D view "solos" the selected flight: hides every
      // other flight entirely, AND within the selected flight hides
      // every metric item (thermal / glide / dive) except the currently
      // active one. With no flight selected this is a no-op; with a
      // flight but no metric selected, the soloed flight shows all its
      // metrics. Toggleable via the 'O' key.
      showOnlySelected:  true,
      // When true, the thermal cylinder bodies are hidden; only the
      // colored center-axis polylines (the cores) remain. Toggleable
      // via the 't' key.
      showOnlyCores:     false,
      hoverTime:         null,    // unix seconds; chart→viewer cursor sync
      parseErrors:       [],
      collapsedSide:     false,
      collapsedChart:    false,
      isFullscreen:      false,
      // null | {state: 'uploading'} | {state: 'ok', url} | {state: 'error', msg}
      shareDialog:       null,
      loadingShare:      false,
      loadingFiles:      false,
      langOpen:          false,
      settingsOpen:      false,
      aboutOpen:         false,
      mode2D:            false,
      flightSort:        'start',
      selectedFlightId:  null,
      primaryColoring:   this.loadStr ('pg-viewer-primary-coloring', 'climb'),
      coloringScope:     this.loadStr ('pg-viewer-coloring-scope',   'selected'),
      trailMode:         this.loadBool('pg-viewer-trail-mode',       false),
      trailWindowS:      this.loadNum ('pg-viewer-trail-window',     60),
      showThermalTraces: this.loadBool('pg-viewer-thermal-traces',   false),
      showDot:           this.loadBool('pg-viewer-show-dot',         true),
      colorings:         COLORINGS,
      activeBottomTab:   'altitude',
      // Selected item index per layer kind; rows in the corresponding
      // bottom-panel tab and color-highlights in the 3D view both read
      // from these. metricKind == null means no metric is currently
      // active in the unified Metrics list. Per-kind indices stay at
      // 0 as a fallback when the user later selects from that kind.
      selected: {
        thermal:    -1,
        glide:      -1,
        dive:       -1,
        routeLeg:   -1,
        waypoint:   -1,
        metricKind: null,
      },
      mapType:           this.loadMapPick('pg-viewer-map', 'satellite', MAP_PROVIDERS_LIST),
      thermalModel:      localStorage.getItem('pg-viewer-thermal-model') || 'ekf',
      MAP_PROVIDERS,
      MAP_PROVIDERS_LIST,
      LANGUAGES,
    }
  },

  mounted() {
    document.addEventListener('fullscreenchange', this.onFullscreenChange)
    document.addEventListener('keydown', this.onKeydown)
    // Ask the browser to mark this origin's storage as persistent so
    // the IGC store survives browser cleanup. Fire-and-forget; some
    // browsers grant silently, others may prompt or refuse.
    if (navigator.storage?.persist) navigator.storage.persist().catch(() => {})
    this.loadFromHash()
  },

  beforeUnmount() {
    document.removeEventListener('fullscreenchange', this.onFullscreenChange)
    document.removeEventListener('keydown', this.onKeydown)
  },

  computed: {
    // Map layers driven by which bottom-panel tab is active. Mutually
    // exclusive: only the active tab's layer is shown. The Altitude
    // tab has no associated layer.
    showRoute()     {return this.activeBottomTab == 'route'},
    showThermals()  {return this.activeBottomTab == 'metrics'},
    showGlides()    {return this.activeBottomTab == 'metrics'},
    showDives()     {return this.activeBottomTab == 'metrics'},
    showWaypoints() {return this.activeBottomTab == 'task'},

    // Flights ordered for display per the user's chosen sort key. The
    // raw `flights` array preserves load order (which determines color
    // assignment); this is only used for child components.
    sortedFlights() {
      const fs = [...this.flights]
      const cmp = {
        start: (a, b) => (a.track.t[0] || 0) - (b.track.t[0] || 0),
        points: (a, b) => (b.score?.score || 0) - (a.score?.score || 0),
        airtime: (a, b) => {
          const da = a.track.t.length ? a.track.t[a.track.t.length - 1] - a.track.t[0] : 0
          const db = b.track.t.length ? b.track.t[b.track.t.length - 1] - b.track.t[0] : 0
          return db - da
        },
        filename: (a, b) =>
          (a.track.filename || '').localeCompare(b.track.filename || ''),
      }[this.flightSort] || ((a, b) => 0)
      fs.sort(cmp)
      return fs
    },

    // Flights as the 3D viewer sees them. When showOnlySelected is on
    // AND a flight is selected, every other flight is forced hidden so
    // the selected one is visually soloed. Per-track hide controls in
    // the UI panels keep reading sortedFlights so they reflect the
    // user-chosen `hidden` state, not this overridden version.
    effectiveFlights() {
      if (!this.showOnlySelected || this.selectedFlightId == null)
        return this.sortedFlights
      const sel = this.selectedFlightId
      return this.sortedFlights.map(f => markRaw({
        ...f,
        hidden: f.id != sel,
      }))
    },

    // Names of thermal models present in any loaded flight, preserving
    // the per-flight ordering. Used to drive the cycle-by-keyboard
    // mechanism and the settings dropdown. Empty when no flights
    // loaded.
    availableThermalModels() {
      const seen = new Set()
      const out  = []
      for (const f of this.flights) {
        const list = f.track.thermalModels
        if (!list) continue
        for (const m of list) {
          if (seen.has(m.name)) continue
          seen.add(m.name)
          out.push(m.name)
        }
      }
      return out
    },
  },

  watch: {
    mapType(v) {this.saveMapPick('pg-viewer-map', v)},
    thermalModel(v) {
      try {localStorage.setItem('pg-viewer-thermal-model', v)} catch (e) {}
      this.applyThermalModel()
    },
    primaryColoring(v) {this.saveStr ('pg-viewer-primary-coloring', v)},
    coloringScope  (v) {this.saveStr ('pg-viewer-coloring-scope',   v)},
    trailMode      (v) {this.saveBool('pg-viewer-trail-mode',       v)},
    trailWindowS   (v) {this.saveNum ('pg-viewer-trail-window',     v)},
    showThermalTraces(v) {this.saveBool('pg-viewer-thermal-traces',   v)},
    showDot        (v) {this.saveBool('pg-viewer-show-dot',         v)},
  },

  methods: {
    // Map-provider id loader: read from localStorage, validate against
    // the allowed list for the given mode, fall back to a default.
    loadMapPick(key, fallback, allowed) {
      try {
        const v = localStorage.getItem(key)
        if (v && allowed.indexOf(v) != -1) return v
      } catch (e) {}
      return fallback
    },

    saveMapPick(key, v) {
      try {localStorage.setItem(key, v)} catch (e) {}
    },

    // Generic localStorage load/save helpers. All swallow exceptions so
    // a private-mode browser or a quota-exceeded condition silently
    // falls back to the default value rather than breaking the page.
    loadStr(key, fallback) {
      try {const v = localStorage.getItem(key); if (v != null) return v} catch (e) {}
      return fallback
    },
    saveStr(key, v) {try {localStorage.setItem(key, v)} catch (e) {}},

    loadNum(key, fallback) {
      try {const v = localStorage.getItem(key)
           if (v != null) {const n = parseFloat(v); if (!Number.isNaN(n)) return n}}
      catch (e) {}
      return fallback
    },
    saveNum(key, v) {try {localStorage.setItem(key, String(v))} catch (e) {}},

    loadBool(key, fallback) {
      try {const v = localStorage.getItem(key); if (v != null) return v == '1'}
      catch (e) {}
      return fallback
    },
    saveBool(key, v) {try {localStorage.setItem(key, v ? '1' : '0')} catch (e) {}},

    // Re-alias each flight's canonical core* fields to the variant
    // matching the current thermalModel setting, then ask the 3D
    // viewer to rebuild thermal entities (cylinders + center-line +
    // dots) so they pick up the new data. Cheap: parse-time work is
    // already done; this is just a pointer swap + entity rebuild for
    // any flight whose thermals are currently visible.
    applyThermalModel() {
      // Fall back to the first available model if the current name
      // isn't present in any loaded flight (e.g. stale localStorage).
      const avail = this.availableThermalModels
      if (avail.length && avail.indexOf(this.thermalModel) == -1) {
        this.thermalModel = avail[0]                 // triggers the watcher
        return
      }
      const keys = ['coreX', 'coreY', 'coreStrength', 'coreRadius',
                    'coreVar', 'coreResid']
      for (const f of this.flights) {
        const list = f.track.thermalModels
        if (!list) continue
        const m = list.find(x => x.name == this.thermalModel)
        if (!m) continue
        for (const k of keys) if (m[k]) f.track[k] = m[k]
      }
      this.$refs.globe?.rebuildThermals()
    },

    async addFiles(files) {
      this.parseErrors = []
      this.loadingFiles = true
      try {
        // Read text + hash every incoming file. Hashing is sub-ms via
        // SubtleCrypto SHA-256, so doing it eagerly is cheap. Dedup by
        // content hash, not filename — two different files that share a
        // name are both kept; the same file dropped twice is skipped.
        const known = new Set(this.flights.map(f => f.contentHash).filter(Boolean))
        const items = []
        for (const file of files) {
          const text = await file.text()
          const hash = await sha256Hex(text)
          if (known.has(hash)) continue
          known.add(hash)
          items.push({name: file.name, text, hash})
        }
        if (!items.length) return

        const baseId = this.nextId()
        const baseIx = this.flights.length
        const results = await Promise.all(items.map(async (item, k) => {
          try {
            return await this.makeFlight(
              item.name, item.text, item.hash, baseId + k, baseIx + k)
          } catch (e) {
            this.parseErrors.push({name: item.name, msg: e.message})
            return null
          }
        }))
        const added = results.filter(Boolean)
        if (added.length) {
          this.flights = [...this.flights, ...added]
          // Apply current thermal-model selection to the new flights
          // (parser leaves the canonical core* fields pointing at
          // whichever algorithm ran second — see parser.js).
          this.applyThermalModel()
          // Auto-select only when this leaves exactly one flight loaded.
          if (this.flights.length == 1) this.selectedFlightId = this.flights[0].id
          this.clearShareHash()
          // Persist parsed-OK items for auto-restore on next page load.
          igcStore.add(items.filter((_, i) => results[i])).catch(() => {})
        }
      } finally {
        this.loadingFiles = false
      }
    },

    // Build a flight object from raw IGC text. `index` is the position
    // in the resulting array, used for color cycling. Parsing, analysis,
    // and scoring all run in a Web Worker; the flight is returned with
    // every field already populated.
    async makeFlight(name, text, hash, id, index) {
      const {track, avgSpeeds, score, takeoff} = await loadInWorker(name, text)
      const f = this.assembleFlight(track, avgSpeeds, score, takeoff, id, index)
      f.contentHash = hash
      return f
    },

    // Build a flight object from already-analyzed parts (e.g. delivered
    // by a v1 share bundle that ships the analysis directly).
    assembleFlight(track, avgSpeeds, score, takeoff, id, index) {
      const color = FLIGHT_COLORS[index % FLIGHT_COLORS.length]
      // markRaw: typed arrays should not be deep-proxied by Vue;
      // reactivity is at the flights-array level via immutable replacement.
      return markRaw({id, track, color, hidden: false, avgSpeeds,
                      terrainHeights: null, score, takeoff,
                      contentHash: null})
    },

    removeFlight(id) {
      const wasSelected = this.selectedFlightId == id
      const idx = this.flights.findIndex(f => f.id == id)
      const removed = this.flights[idx]
      const remaining = this.flights.filter(f => f.id != id)
      this.flights = remaining
      if (wasSelected) {
        // Pick the flight that took the removed slot's position; fall
        // back to the new last entry, or null if empty.
        const next = remaining[idx] || remaining[remaining.length - 1] || null
        this.selectedFlightId = next ? next.id : null
      }
      this.clearShareHash()
      if (removed?.contentHash)
        igcStore.remove(removed.contentHash).catch(() => {})
    },

    clearFlights() {
      this.flights          = []
      this.selectedFlightId = null
      this.parseErrors      = []
      this.clearShareHash()
      igcStore.clear().catch(() => {})
    },

    // Re-parse and load every IGC currently in IndexedDB. Called from
    // mounted/loadFromHash when there's no share-bundle hash in the URL.
    async loadIgcsFromStore() {
      let stored
      try {stored = await igcStore.all()}
      catch (e) {return}
      if (!stored.length) return
      this.loadingFiles = true
      try {
        const baseId = this.nextId()
        const baseIx = this.flights.length
        const results = await Promise.all(stored.map(async (item, k) => {
          try {
            return await this.makeFlight(
              item.name, item.text, item.hash, baseId + k, baseIx + k)
          } catch (e) {
            this.parseErrors.push({name: item.name, msg: e.message})
            return null
          }
        }))
        const added = results.filter(Boolean)
        if (added.length) {
          this.flights = [...this.flights, ...added]
          this.applyThermalModel()
          if (this.flights.length == 1) this.selectedFlightId = this.flights[0].id
        }
      } finally {
        this.loadingFiles = false
      }
    },

    // Drop a #v1=... fragment from the URL bar without reloading. Called
    // whenever the loaded flight set diverges from what the share link
    // points to.
    clearShareHash() {
      if (location.hash.startsWith(SHARE_HASH_PREFIX))
        history.replaceState(null, '', location.pathname + location.search)
    },

    selectFlight(id) {this.selectedFlightId = id},

    toggleHidden(id) {
      this.flights = this.flights.map(
        f => f.id == id ? markRaw({...f, hidden: !f.hidden}) : f)
    },

    nextId() {
      return this.flights.reduce((m, f) => m < f.id ? f.id : m, 0) + 1
    },

    toggleFullscreen() {
      if (document.fullscreenElement) document.exitFullscreen()
      else document.documentElement.requestFullscreen()
    },

    onFullscreenChange() {
      this.isFullscreen = !!document.fullscreenElement
    },

    snapToView() {
      this.$refs.globe?.flyToAll()
    },

    zoomToHover() {
      this.$refs.globe?.flyToHover()
    },

    // Wrap a fly call so we exit 2D mode first if needed. The mode2D
    // watcher in GlobeViewer triggers its own flyToAll, so we defer the
    // requested fly by a tick so it wins.
    _flyAfter2D(fn) {
      const wasIn2D = this.mode2D
      if (wasIn2D) this.mode2D = false
      if (wasIn2D) this.$nextTick(fn)
      else fn()
    },

    // Fly to a thermal segment of the selected flight. Triggered from
    // _flyToItem when kind == 'thermal'. Uses GlobeViewer's
    // thermal-aware framing (cylinder bbox).
    flyToThermal(range, idx = -1) {
      const flight = this.flights.find(f => f.id == this.selectedFlightId)
      if (!flight) return
      this._flyAfter2D(() => this.$refs.globe?.flyToThermal(
        flight, [range.a, range.b], idx))
    },

    // Map a layer kind to the bottom-panel tab and the per-kind flyTo.
    // Used by 3D click handlers to route picks back to the right tab.

    onItemClicked({kind, idx}) {
      const tab = KIND_TO_TAB[kind]
      if (!tab) return
      this.activeBottomTab = tab
      const isMetric = kind == 'thermal' || kind == 'glide' || kind == 'dive'
      // Re-clicking the currently active metric deselects (toggle).
      // All metric items become visible again under
      // showOnlySelected mode.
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
      this._flyToItem(kind, idx)
    },

    // Unified, time-ordered list of metric items for the selected
    // flight: thermals + glides + dives sorted by start fix index.
    // Returns [{kind, idx}, ...]; mirrors MetricsPanel's `rows`.
    _metricRows() {
      const flight = this.flights.find(f => f.id == this.selectedFlightId)
      if (!flight) return []
      const t   = flight.track
      const out = []
      const ths = t.thermals || []
      for (let i = 0; i < ths.length; i++)
        out.push({kind: 'thermal', idx: i, a: ths[i][0]})
      const gs = t.glides || []
      for (let i = 0; i < gs.length; i++)
        out.push({kind: 'glide', idx: i, a: gs[i][0]})
      const ds = t.dives || []
      for (let i = 0; i < ds.length; i++)
        out.push({kind: 'dive', idx: i, a: ds[i][0]})
      out.sort((p, q) => p.a - q.a)
      return out
    },

    // Move metric selection by `delta` (±1) in unified-list order
    // and fly to the new item. Activates the Metrics tab if it
    // wasn't already.
    _stepMetric(delta) {
      const rows = this._metricRows()
      if (!rows.length) return
      let next
      if (!this.selected.metricKind) {
        // Nothing selected yet; first arrow press enters the list at
        // its top (regardless of direction). Subsequent presses step
        // from there with wraparound.
        next = rows[0]
      } else {
        const cur = this.selected.metricKind
        const i   = rows.findIndex(r => r.kind == cur && r.idx == this.selected[cur])
        const cur0 = i < 0 ? 0 : i
        const n    = rows.length
        next = rows[((cur0 + delta) % n + n) % n]
      }
      if (!next) return
      this.activeBottomTab    = 'metrics'
      this.selected[next.kind] = next.idx
      this.selected.metricKind = next.kind
      this._flyToItem(next.kind, next.idx)
    },

    onKeydown(e) {
      const tgt = e.target && e.target.tagName
      if (tgt == 'INPUT' || tgt == 'TEXTAREA' || tgt == 'SELECT') return
      if (e.target && e.target.isContentEditable) return

      // Number keys 1..9 directly select the Nth available thermal
      // model (1-indexed). Out-of-range keys are ignored.
      if ('1' <= e.key && e.key <= '9') {
        const list = this.availableThermalModels
        const idx  = parseInt(e.key, 10) - 1
        if (idx < list.length) {
          this.thermalModel = list[idx]
          e.preventDefault()
        }
        return
      }

      // T: toggle cylinder-body visibility (cores stay shown).
      if (e.key == 't' || e.key == 'T') {
        this.showOnlyCores = !this.showOnlyCores
        e.preventDefault()
        return
      }

      // O: toggle "Show only selected" — solo the selected flight and
      // hide non-active metric items within it.
      if (e.key == 'o' || e.key == 'O') {
        this.showOnlySelected = !this.showOnlySelected
        e.preventDefault()
        return
      }

      // S: toggle the shadow wall under the selected flight.
      if (e.key == 's' || e.key == 'S') {
        this.showShadow = !this.showShadow
        e.preventDefault()
        return
      }

      const tab = this.activeBottomTab
      if (tab != 'metrics' && tab != 'route' && tab != 'task') return
      const ARROW_ORBIT_RAD = 15 * Math.PI / 180
      if (e.key == 'ArrowLeft' && tab == 'metrics') {
        this.$refs.globe?.orbitBy(ARROW_ORBIT_RAD)
        e.preventDefault()
      } else if (e.key == 'ArrowRight' && tab == 'metrics') {
        this.$refs.globe?.orbitBy(-ARROW_ORBIT_RAD)
        e.preventDefault()
      } else if (e.key == 'ArrowUp' || e.key == 'ArrowDown') {
        const delta = e.key == 'ArrowUp' ? 1 : -1
        if (tab == 'metrics')    this._stepMetric(delta)
        else if (tab == 'route') this.$refs.bottomPanel?.stepRoute(delta)
        else                     this.$refs.bottomPanel?.stepTask(delta)
        e.preventDefault()
      }
    },

    _flyToItem(kind, idx) {
      const flight = this.flights.find(f => f.id == this.selectedFlightId)
      if (!flight) return
      const t = flight.track
      // Use takeoff elevation as a heuristic "task altitude" for flyTos
      // that don't have native elevation data, so the camera target
      // doesn't end up underground in mountainous regions.
      const eleHint = t.ele && t.ele.length ? t.ele[0] : 0
      if (kind == 'thermal') {
        const seg = t.thermals?.[idx]
        if (seg) this.flyToThermal({a: seg[0], b: seg[1]}, idx)
      } else if (kind == 'glide' || kind == 'dive') {
        const seg = (kind == 'glide' ? t.glides : t.dives)?.[idx]
        if (!seg) return
        this._flyAfter2D(() => this.$refs.globe?.flyToFixRange(
          flight, [seg[0], seg[1]]))
      } else if (kind == 'waypoint') {
        // WaypointsPanel shows interior turnpoints only: drops the
        // first (TAKEOFF) and last (LANDING) C-record entries. The
        // alternating row index references this interior subset.
        const all = t.declaration?.tps
        if (!all || all.length < 3) return
        const isNull = c => c.lat == 0 && c.lon == 0
        const interior = all.slice(1, -1).filter(tp => !isNull(tp.coord))
        const coords = idx % 2 == 0
          ? [interior[idx / 2]?.coord]
          : [interior[(idx - 1) / 2]?.coord,
             interior[(idx + 1) / 2]?.coord]
        const real = coords.filter(c => c)
        if (!real.length) return
        this._flyAfter2D(() => this.$refs.globe?.flyToCoords(
          real, eleHint, {clampToGround: true}))
      } else if (kind == 'routeLeg') {
        // RoutePanel emits a rich payload (point or leg with full
        // coords) so we don't have to re-derive point ↔ leg
        // alignment from a row index. `idx` here is the payload
        // object from RoutePanel.onRowClick.
        const off = t.geoidOffset || 0
        const bump = c => ({
          lat: c.lat, lon: c.lon, latDeg: c.latDeg, lonDeg: c.lonDeg,
          ele: c.ele + off,
        })
        let coords, onGround
        if (idx && idx.type == 'point') {
          coords = [bump(idx.coord)]
          // S/E sit on terrain; clamp so they don't end up ~50m
          // underground (orthometric track.ele vs ellipsoidal Cesium).
          // Interior turnpoints and leg endpoints are in-air.
          onGround = idx.kind == 'takeoff' || idx.kind == 'landing'
        } else if (idx && idx.type == 'leg') {
          coords   = [bump(idx.a), bump(idx.b)]
          onGround = false
        } else return
        this._flyAfter2D(() => this.$refs.globe?.flyToCoords(
          coords, eleHint, {clampToGround: onGround}))
      }
    },

    onTerrainReady({id, heights}) {
      this.flights = this.flights.map(
        f => f.id == id ? markRaw({...f, terrainHeights: heights}) : f)
    },

    pickLang(code) {
      setLang(code)
      this.langOpen = false
    },

    async createShareLink() {
      if (!this.flights.length) return
      this.shareDialog = {state: 'uploading'}
      try {
        const blob = await pack(this.flights)
        const id   = await uploadBlob(blob)
        const url  = location.origin + location.pathname + location.search + SHARE_HASH_PREFIX + id
        history.replaceState(null, '', url)
        this.shareDialog = {state: 'ok', url}
      } catch (e) {
        this.shareDialog = {state: 'error', msg: e.message}
      }
    },

    async copyShareLink() {
      if (this.shareDialog?.state != 'ok') return
      try {
        await navigator.clipboard.writeText(this.shareDialog.url)
        this.shareDialog = {...this.shareDialog, copied: true}
      } catch (e) {
        // Fallback: select the text in the input.
      }
    },

    dismissShareDialog() {this.shareDialog = null},

    async loadFromHash() {
      const hash = window.location.hash || ''
      if (!hash.startsWith(SHARE_HASH_PREFIX)) {
        // No share bundle in URL — auto-restore IGCs from IndexedDB.
        await this.loadIgcsFromStore()
        return
      }
      const id = hash.slice(SHARE_HASH_PREFIX.length)
      this.parseErrors  = []
      this.loadingShare = true
      try {
        const blob    = await fetchById(id)
        const flights = await unpack(blob)
        // Dedup by content hash. v1 bundles ship plainTrack rather than
        // text; hash the JSON of plainTrack as a stand-in for content.
        const known    = new Set(this.flights.map(f => f.contentHash).filter(Boolean))
        const incoming = []
        for (const f of flights) {
          const src = f.text || JSON.stringify(f.plainTrack || {})
          const hash = await sha256Hex(src)
          if (known.has(hash)) continue
          known.add(hash)
          incoming.push({...f, _hash: hash})
        }
        const baseId = this.nextId()
        const baseIx = this.flights.length
        const results = await Promise.all(incoming.map(async (f, k) => {
          try {
            // v1 bundle: analysis already shipped, no worker round-trip.
            if (f.plainTrack) {
              const track = Track.fromPlain(f.plainTrack)
              const fl = this.assembleFlight(
                track, f.avgSpeeds, f.score, f.takeoff || null,
                baseId + k, baseIx + k)
              fl.contentHash = f._hash
              return fl
            }
            // Legacy bundle: raw IGC text → run the worker pipeline.
            return await this.makeFlight(
              f.name, f.text, f._hash, baseId + k, baseIx + k)
          } catch (e) {
            this.parseErrors.push({name: f.name, msg: e.message})
            return null
          }
        }))
        const added = results.filter(Boolean)
        if (added.length) {
          this.flights = [...this.flights, ...added]
          this.applyThermalModel()
          if (this.flights.length == 1) this.selectedFlightId = this.flights[0].id
        }
      } catch (e) {
        this.parseErrors.push({name: 'shared link', msg: e.message})
      } finally {
        this.loadingShare = false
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
      :collapsed='collapsedSide',
      :parse-errors='parseErrors',
      :thermal-model='thermalModel',
      @files='addFiles',
      @select='selectFlight',
      @toggle-hidden='toggleHidden',
      @update:collapsed='collapsedSide = $event',
      @share='createShareLink',
      @clear='clearFlights',
      @remove='removeFlight')

    .viewer-area
      globe-viewer.viewer(
        ref='globe',
        :flights='effectiveFlights',
        :selected-id='selectedFlightId',
        :primary-coloring='primaryColoring',
        :coloring-scope='coloringScope',
        :trail-mode='trailMode',
        :trail-window-s='trailWindowS',
        :show-dot='showDot',
        :show-shadow='showShadow',
        :show-only-selected='showOnlySelected',
        :show-only-cores='showOnlyCores',
        :show-waypoints='showWaypoints',
        :show-thermals='showThermals',
        :show-thermal-traces='showThermalTraces',
        :show-glides='showGlides',
        :show-dives='showDives',
        :show-route='showRoute',
        :hover-time='hoverTime',
        :show-empty='!loadingShare',
        :mode2-d='mode2D',
        :map-type='mapType',
        :selected='selected',
        @terrain-ready='onTerrainReady',
        @item-clicked='onItemClicked',
        @item-double-clicked='onItemDoubleClicked')
      .viewer-buttons
        .lang-selector
          button.icon(:title='"Language"', @click='langOpen = !langOpen')
            | {{ $lang.value.toUpperCase() }}
          .lang-menu(v-if='langOpen')
            button.lang-option(
              v-for='code in LANGUAGES',
              :key='code',
              :class='{active: $lang.value == code}',
              @click='pickLang(code)')
              | {{ code.toUpperCase() }}
        button.icon(
          :title='isFullscreen ? $t("Exit fullscreen") : $t("Fullscreen")',
          @click='toggleFullscreen')
          minimize(v-if='isFullscreen', :size='16')
          maximize(v-else, :size='16')
        button.icon(
          :disabled='!flights.length',
          :title='$t("Snap to view")',
          @click='snapToView')
          crosshair(:size='16')
        button.icon.mode-toggle(
          :title='mode2D ? $t("Switch to 3D") : $t("Switch to 2D")',
          @click='mode2D = !mode2D')
          | {{ mode2D ? '2D' : '3D' }}
        button.icon(
          :title='$t("Settings")',
          @click='settingsOpen = !settingsOpen')
          settings(:size='16')
        button.icon(
          :title='$t("About")',
          @click='aboutOpen = !aboutOpen')
          info(:size='16')

  bottom-panel.chart(
    ref='bottomPanel',
    :flights='sortedFlights',
    :selected-id='selectedFlightId',
    :collapsed='collapsedChart',
    :hover-time='hoverTime',
    :active-tab='activeBottomTab',
    :selected='selected',
    :thermal-model='thermalModel',
    @update:collapsed='collapsedChart = $event',
    @update:active-tab='activeBottomTab = $event',
    @update:selected='selected = $event',
    @hover='hoverTime = $event',
    @zoom-to-fit='zoomToHover',
    @fly-to-item='_flyToItem($event.kind, $event.idx)')

  .modal-overlay(v-if='aboutOpen', @click.self='aboutOpen = false')
    .modal.about-modal
      .about-header
        span.about-icon 🪂
        .modal-title PG Viewer
      .about-body(v-html='$t("about")')
      .about-author Joseph Coffland
      .modal-actions
        button(@click='aboutOpen = false') {{ $t('Close') }}

  .modal-overlay(v-if='settingsOpen', @click.self='settingsOpen = false')
    .modal.settings-modal
      .modal-title {{ $t('Settings') }}

      section
        h3 {{ $t('Sort tracks by') }}
        select(
          v-model='flightSort',
          :title='"Order in which loaded tracks appear in the side list"')
          option(value='start')    {{ $t('Start time') }}
          option(value='points')   {{ $t('Points') }}
          option(value='airtime')  {{ $t('Airtime') }}
          option(value='filename') {{ $t('Filename') }}

      section
        h3 {{ $t('Track coloring') }}
        .coloring-row
          select(
            v-model='coloringScope',
            :title='"Apply the coloring to only the selected track, or to every visible track"')
            option(value='selected') {{ $t('Selected') }}
            option(value='all')      {{ $t('All') }}
          select(
            v-model='primaryColoring',
            :title='"Variable used to color the track polyline in the 3D view"')
            option(
              v-for='c in colorings',
              :key='c.key',
              :value='c.key',
              :title='$t(c.help)')
              | {{ $t(c.label) }}

      section
        h3 {{ $t('Map') }}
        select(
          v-model='mapType',
          :title='"Imagery provider for the 3D map background"')
          option(v-for='id in MAP_PROVIDERS_LIST', :key='id', :value='id')
            | {{ MAP_PROVIDERS[id].label }}

      section
        .options
          label.option(:title='"Render a translucent vertical wall under the selected flight from each fix down to the terrain (toggle with S)"')
            input(type='checkbox', v-model='showShadow')
            span.lbl {{ $t('Shadow') }}
            kbd.key S
          label.option(:title='"Solo the selected flight: hide every other track, and within this track hide every metric item except the active one (toggle with O)"')
            input(type='checkbox', v-model='showOnlySelected')
            span.lbl {{ $t('Show only selected') }}
            kbd.key O
          label.option(:title='"Hide thermal cylinder bodies; show only the colored core lines (toggle with T)"')
            input(type='checkbox', v-model='showOnlyCores')
            span.lbl {{ $t('Show only cores') }}
            kbd.key T
          label.option(:title='"Show the per-pilot dot at the hover-time position"')
            input(type='checkbox', v-model='showDot')
            span.lbl {{ $t('Show pilot dot') }}
          label.option(:title='"Render only the part of each track within ±window seconds of the hover time, fading at the ends"')
            input(type='checkbox', v-model='trailMode')
            span.lbl {{ $t('Trail mode') }}
          label.option(:title='"Render Lagrangian parcel projections from each lifting fix in a thermal: a short line through the fix extrapolated by the local wind and the fix\'s lift, fading with confidence over ±60 s"')
            input(type='checkbox', v-model='showThermalTraces')
            span.lbl {{ $t('Show thermal traces') }}
        .trail-row(v-if='trailMode', :title='"Half-width of the visible trail in seconds"')
          span.lbl {{ $t('Trail window') }}
          input(type='range', min='5', max='300', step='5', v-model.number='trailWindowS')
          span.val {{ trailWindowS }}s

      section
        h3 {{ $t('Thermal model') }}
        .model-row
          select(
            v-model='thermalModel',
            :title='"Algorithm used to estimate each thermal\'s core position, radius, and strength"')
            option(v-for='name in availableThermalModels', :value='name', :key='name')
              | {{ name }}
          .keys
            kbd.key(
              v-for='(name, i) in availableThermalModels',
              :key='name',
              :title='"Press " + (i + 1) + " for " + name')
              | {{ i + 1 }}

      .modal-actions
        button(@click='settingsOpen = false') {{ $t('Close') }}

  .modal-overlay(v-if='loadingShare || loadingFiles')
    .modal
      .pacifier
      .modal-text {{ $t('Loading flights…') }}

  .modal-overlay(v-if='shareDialog', @click.self='dismissShareDialog')
    .modal
      template(v-if='shareDialog.state == "uploading"')
        .pacifier
        .modal-text {{ $t('Uploading flights…') }}

      template(v-else-if='shareDialog.state == "ok"')
        .modal-title {{ $t('Shareable link') }}
        input.modal-url(:value='shareDialog.url', readonly, @focus='$event.target.select()')
        .modal-actions
          button(@click='copyShareLink') {{ shareDialog.copied ? $t('Copied') : $t('Copy') }}
          button(@click='dismissShareDialog') {{ $t('Close') }}

      template(v-else)
        .modal-title {{ $t('Share failed') }}
        .modal-text {{ shareDialog.msg }}
        .modal-actions
          button(@click='dismissShareDialog') {{ $t('Close') }}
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

    .viewer-area
      flex 1
      min-width 0
      position relative

      .viewer
        position absolute
        inset 0

      .viewer-buttons
        position absolute
        top 8px
        right 8px
        z-index 10
        display flex
        flex-direction column
        gap 6px

        button
          display flex
          align-items center
          justify-content center
          min-width 30px
          min-height 26px
          background rgba(0, 0, 0, 0.6)
          border 1px solid #555
          color #eee
          font-size 16px
          line-height 1
          padding 4px 8px
          cursor pointer
          border-radius 3px

          &:hover:not(:disabled)
            background rgba(40, 40, 40, 0.85)
            border-color #888

          &:disabled
            opacity 0.4
            cursor not-allowed

        button.mode-toggle
          font-size 12px
          font-weight 600

        .lang-selector
          position relative

          .lang-menu
            position absolute
            top 0
            right calc(100% + 4px)
            display flex
            flex-direction row
            gap 4px

            .lang-option
              font-size 13px

              &.active
                background rgba(80, 80, 100, 0.85)
                border-color #aaa

  .modal-overlay
    position fixed
    inset 0
    background rgba(0, 0, 0, 0.6)
    display flex
    align-items center
    justify-content center
    z-index 100

    .modal
      background #222
      border 1px solid #444
      border-radius 4px
      padding 16px 20px
      min-width 360px
      max-width 90vw
      display flex
      flex-direction column
      gap 12px

      .modal-title
        font-size 14px
        font-weight 600

      .modal-text
        font-size 13px
        color #ccc

      .modal-url
        font-family monospace
        font-size 12px
        background #1a1a1a
        color #eee
        border 1px solid #444
        border-radius 3px
        padding 6px 8px
        width 100%

      .modal-actions
        display flex
        justify-content flex-end
        gap 8px

      .pacifier
        width 28px
        height 28px
        align-self center
        border 3px solid #444
        border-top-color #88c
        border-radius 50%
        animation spin 0.8s linear infinite

    .settings-modal
      .modal-title
        font-size 16px
        font-weight 600
        margin-bottom 4px

      .key
        font-family monospace
        font-size 11px
        color #aaa
        background #2a2a2a
        border 1px solid #444
        border-radius 3px
        padding 1px 5px
        min-width 14px
        text-align center

      section
        h3
          margin 0 0 8px 0
          font-size 11px
          text-transform uppercase
          letter-spacing 0.5px
          color #888

        .options
          display flex
          flex-direction column
          gap 4px

        .option
          display flex
          align-items center
          gap 6px
          font-size 13px
          cursor pointer

          input
            cursor pointer

          .lbl
            flex 1

      .model-row
        display flex
        align-items center
        gap 6px

        .keys
          display flex
          gap 3px
          margin-left auto

      .coloring-row
        display flex
        align-items center
        gap 6px

      .trail-row
        display flex
        align-items center
        gap 6px
        margin-top 6px

        .lbl
          flex 0 0 auto
          font-size 13px

        input[type=range]
          flex 1

        .val
          flex 0 0 auto
          font-size 12px
          color #aaa
          min-width 36px
          text-align right

    .about-modal
      max-width 520px
      max-height 80vh

      .about-header
        display flex
        align-items center
        gap 12px

        .about-icon
          font-size 32px
          line-height 1
          flex-shrink 0

      .about-body
        font-size 13px
        color #ccc
        overflow-y auto

        h4
          margin 12px 0 2px 0
          font-size 12px
          font-weight 600
          color #ddd
          text-transform uppercase
          letter-spacing 0.4px

          &:first-child
            margin-top 0

        p
          margin 0
          line-height 1.5

      .about-author
        font-size 12px
        color #888
        text-align right
        font-style italic

@keyframes spin
  to
    transform rotate(360deg)
</style>
