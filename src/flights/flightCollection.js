// FlightCollection — the per-app store of loaded flights, plus the
// file/share/persistence plumbing that mutates it. Owns the Vue refs so
// reactivity is preserved across App.vue / TrackControls / GlobeViewer.
//
// Used by App.vue as:
//   this.flightCollection = new FlightCollection()
//   ...this.flightCollection.flights.value...      (reactive array)
//   await this.flightCollection.addFiles(files)
//
// All async error paths funnel into `parseErrors.value` (a list of
// `{name, msg}` records) rather than throwing, so the UI can list them
// without breaking the page.

import {markRaw, ref}      from 'vue'
import {loadInWorker}      from '../analysis/analysisPool.js'
import {Track}             from '../analysis/track.js'
import {pack, unpack}      from '../share/bundle.js'
import {uploadBlob, fetchById} from '../share/backend.js'
import * as igcStore       from '../util/igcStore.js'
import {sha256Hex}         from '../util/hash.js'


// Hash prefix for the share URL. Bumping this lets us evolve the format.
export const SHARE_HASH_PREFIX = '#v1='


// Per-flight color cycle.
// Glasbey-derived palette of 28 maximum-contrast categorical colors;
// black, white, and grays excluded.
const FLIGHT_COLORS = [
  '#DA0007', '#8D39FF', '#018607', '#00AEC9', '#9AFD04', '#FF7FD2', '#6E004E',
  '#FFA827', '#010099', '#887169', '#00493D', '#4F2500', '#00FED1', '#BEB8FF',
  '#96B579', '#C300BB', '#1D67A4', '#230040', '#DFB3B4', '#FEF58E', '#4F425C',
  '#A57D01', '#FC7464', '#3A836F', '#830005', '#A37CB5', '#2C4F00', '#A0E2FF',
]


// Sort comparators keyed by the user-pickable sort mode.
const SORTERS = {
  start:   (a, b) => (a.track.t[0] || 0) - (b.track.t[0] || 0),
  points:  (a, b) => (b.score?.score || 0) - (a.score?.score || 0),
  airtime: (a, b) => {
    const da = a.track.t.length ? a.track.t[a.track.t.length - 1] - a.track.t[0] : 0
    const db = b.track.t.length ? b.track.t[b.track.t.length - 1] - b.track.t[0] : 0
    return db - da
  },
  filename: (a, b) =>
    (a.track.filename || '').localeCompare(b.track.filename || ''),
}


// Drop a #v1=... fragment from the URL bar without reloading.
// No-op outside a browser (tests, SSR).
const clearShareHash = () => {
  if (typeof location == 'undefined') return
  if (location.hash.startsWith(SHARE_HASH_PREFIX))
    history.replaceState(null, '', location.pathname + location.search)
}


export class FlightCollection {
  constructor() {
    this.flights          = ref([])
    this.parseErrors      = ref([])
    this.loadingFiles     = ref(false)
    this.loadingShare     = ref(false)
    this.selectedFlightId = ref(null)
    // Active thermal model name. Callers (App) initialise from
    // localStorage and watch this ref for downstream effects (viewer
    // rebuild, UI toast, persistence). setThermalModel() applies the
    // model to each loaded track and updates the ref; the watcher
    // picks up the change.
    this.thermalModelName = ref('flow')
  }


  // ---- selection ----

  // The currently-selected flight, or null. Reactive (reads
  // selectedFlightId.value and flights.value, so callers can wrap in a
  // computed that tracks both).
  get selectedFlight() {
    const id = this.selectedFlightId.value
    return id == null ? null : this.flights.value.find(f => f.id == id) || null
  }

  // Flights sorted by the named comparator (`start`, `points`, `airtime`,
  // `filename`). Returns a shallow copy; load order is preserved on the
  // underlying ref so per-flight colour assignments don't drift.
  sorted(sortKey) {
    const cmp = SORTERS[sortKey] || (() => 0)
    return [...this.flights.value].sort(cmp)
  }

  select(id) { this.selectedFlightId.value = id }

  toggleHidden(id) {
    this.flights.value = this.flights.value.map(
      f => f.id == id ? markRaw({...f, hidden: !f.hidden}) : f)
  }

  // Patch a flight in place by id. Used by the terrain-ready handler
  // and other "mutate one flight, keep everything else" flows.
  patch(id, fields) {
    this.flights.value = this.flights.value.map(
      f => f.id == id ? markRaw({...f, ...fields}) : f)
  }


  // ---- core mutations ----

  remove(id) {
    const wasSelected = this.selectedFlightId.value == id
    const idx         = this.flights.value.findIndex(f => f.id == id)
    const removed     = this.flights.value[idx]
    const remaining   = this.flights.value.filter(f => f.id != id)
    this.flights.value = remaining
    if (wasSelected) {
      // Pick the flight that took the removed slot's position; fall
      // back to the new last entry, or null if empty.
      const next = remaining[idx] || remaining[remaining.length - 1] || null
      this.selectedFlightId.value = next ? next.id : null
    }
    clearShareHash()
    if (removed?.contentHash) igcStore.remove(removed.contentHash).catch(() => {})
  }

  clear() {
    this.flights.value          = []
    this.selectedFlightId.value = null
    this.parseErrors.value      = []
    clearShareHash()
    igcStore.clear().catch(() => {})
  }


  // ---- loaders ----

  // Add IGCs from File objects (drag/drop, file input). Dedup by content
  // hash — two different files that share a name are both kept; the
  // same file dropped twice is skipped. Parsed-OK items are persisted
  // to IndexedDB so they auto-restore on next page load.
  async addFiles(files) {
    this.parseErrors.value  = []
    this.loadingFiles.value = true
    try {
      const known = new Set(
        this.flights.value.map(f => f.contentHash).filter(Boolean))
      const items = []
      for (const file of files) {
        const text = await file.text()
        const hash = await sha256Hex(text)
        if (known.has(hash)) continue
        known.add(hash)
        items.push({name: file.name, text, hash})
      }
      if (!items.length) return

      const baseId = this._nextId()
      const baseIx = this.flights.value.length
      const results = await Promise.all(items.map(async (item, k) => {
        try {
          return await this._makeFlight(
            item.name, item.text, item.hash, baseId + k, baseIx + k)
        } catch (e) {
          this.parseErrors.value.push({name: item.name, msg: e.message})
          return null
        }
      }))
      const added = results.filter(Boolean)
      this._commitAdded(added, () => {
        clearShareHash()
        igcStore.add(items.filter((_, i) => results[i])).catch(() => {})
      })
    } finally {
      this.loadingFiles.value = false
    }
  }

  // Read IGCs already in IndexedDB and re-parse them. Called when the
  // page loads with no share-bundle hash in the URL.
  async loadFromStore() {
    let stored
    try { stored = await igcStore.all() } catch { return }
    if (!stored.length) return
    this.loadingFiles.value = true
    try {
      const baseId = this._nextId()
      const baseIx = this.flights.value.length
      const results = await Promise.all(stored.map(async (item, k) => {
        try {
          return await this._makeFlight(
            item.name, item.text, item.hash, baseId + k, baseIx + k)
        } catch (e) {
          this.parseErrors.value.push({name: item.name, msg: e.message})
          return null
        }
      }))
      this._commitAdded(results.filter(Boolean))
    } finally {
      this.loadingFiles.value = false
    }
  }

  // Fetch and unpack a share bundle by id (the part after SHARE_HASH_PREFIX
  // in the URL). v1 bundles ship the analysis directly; legacy bundles
  // carry raw IGC text and run through the worker pipeline.
  async loadFromShare(id) {
    this.parseErrors.value  = []
    this.loadingShare.value = true
    try {
      const blob       = await fetchById(id)
      const remote     = await unpack(blob)
      const known      = new Set(
        this.flights.value.map(f => f.contentHash).filter(Boolean))
      const incoming   = []
      for (const f of remote) {
        const src  = f.text || JSON.stringify(f.plainTrack || {})
        const hash = await sha256Hex(src)
        if (known.has(hash)) continue
        known.add(hash)
        incoming.push({...f, _hash: hash})
      }
      const baseId = this._nextId()
      const baseIx = this.flights.value.length
      const results = await Promise.all(incoming.map(async (f, k) => {
        try {
          if (f.plainTrack) {
            const track = Track.fromPlain(f.plainTrack)
            const fl = this._assembleFlight(
              track, f.avgSpeeds, f.score, f.takeoff || null,
              baseId + k, baseIx + k)
            fl.contentHash = f._hash
            return fl
          }
          return await this._makeFlight(
            f.name, f.text, f._hash, baseId + k, baseIx + k)
        } catch (e) {
          this.parseErrors.value.push({name: f.name, msg: e.message})
          return null
        }
      }))
      this._commitAdded(results.filter(Boolean))
    } catch (e) {
      this.parseErrors.value.push({name: 'shared link', msg: e.message})
    } finally {
      this.loadingShare.value = false
    }
  }


  // Append newly-loaded flights to the reactive array, auto-select the
  // first if the list was empty, run an optional loader-specific side
  // effect (e.g. persist to IndexedDB, clear the share-hash from the
  // URL), and re-apply the active thermal model so the new tracks pick
  // up the right core* aliases. No-op when `added` is empty.
  _commitAdded(added, sideEffect = null) {
    if (!added.length) return
    this.flights.value = [...this.flights.value, ...added]
    if (this.flights.value.length == 1)
      this.selectedFlightId.value = this.flights.value[0].id
    if (sideEffect) sideEffect()
    this._refreshThermalModel()
  }


  // ---- thermal model ----

  // Names of thermal models present in any loaded flight, preserving
  // per-flight ordering. Empty when no flights are loaded.
  availableThermalModels() {
    const seen = new Set()
    const out  = []
    for (const f of this.flights.value) {
      const list = f.track.thermalModels
      if (!list) continue
      for (const m of list) {
        if (seen.has(m.name)) continue
        seen.add(m.name)
        out.push(m.name)
      }
    }
    return out
  }

  // Select the Nth available thermal model (1-indexed) — keyboard
  // 1..9 shortcut handler. Returns true if a model was switched to.
  setThermalModelNum(num) {
    const list = this.availableThermalModels()
    const idx  = num - 1
    if (idx < 0 || idx >= list.length) return false
    this.setThermalModel(list[idx])
    return true
  }

  // Set the active thermal model. Validates `name` against the
  // currently-available list; falls back to the first available model
  // if the requested one isn't present. Applies the model's core*
  // fields to each loaded flight's track and updates
  // `thermalModelName.value`. App watches that ref for downstream
  // effects (viewer rebuild, UI toast, localStorage save).
  setThermalModel(name) {
    const avail = this.availableThermalModels()
    if (avail.length && avail.indexOf(name) == -1) name = avail[0]
    if (!name) return
    if (this.flights.value.length) this._applyThermalModelToTracks(name)
    this.thermalModelName.value = name
  }

  // Re-evaluate the active model after the loaded flight set has
  // shifted. If the active model is no longer present, falls back to
  // the first available. Otherwise re-applies (so newly-added flights
  // pick up the right core* aliases). No-op when no flights are loaded
  // and no fallback is needed.
  _refreshThermalModel() {
    const avail = this.availableThermalModels()
    if (!avail.length) return
    const cur = this.thermalModelName.value
    if (avail.indexOf(cur) == -1) this.setThermalModel(avail[0])
    else                          this.setThermalModel(cur)
  }

  // Re-alias each flight's canonical core* fields to the variant
  // matching the named model. Cheap pointer swap.
  _applyThermalModelToTracks(name) {
    const keys = ['coreX', 'coreY', 'coreStrength', 'coreRadius',
                  'coreVar', 'coreResid']
    for (const f of this.flights.value) {
      const list = f.track.thermalModels
      if (!list) continue
      const m = list.find(x => x.name == name)
      if (!m) continue
      for (const k of keys) if (m[k]) f.track[k] = m[k]
    }
  }


  // ---- share ----

  // Returns the share URL on success, or throws on error.
  async createShareLink() {
    const blob = await pack(this.flights.value)
    const id   = await uploadBlob(blob)
    const url  = location.origin + location.pathname +
                 location.search + SHARE_HASH_PREFIX + id
    history.replaceState(null, '', url)
    return url
  }


  // ---- internals ----

  _nextId() {
    return this.flights.value.reduce((m, f) => m < f.id ? f.id : m, 0) + 1
  }

  async _makeFlight(name, text, hash, id, index) {
    const {track, avgSpeeds, score, takeoff} = await loadInWorker(name, text)
    const f = this._assembleFlight(track, avgSpeeds, score, takeoff, id, index)
    f.contentHash = hash
    return f
  }

  // markRaw: typed arrays should not be deep-proxied by Vue; reactivity
  // is at the flights-array level via immutable replacement.
  _assembleFlight(track, avgSpeeds, score, takeoff, id, index) {
    const color = FLIGHT_COLORS[index % FLIGHT_COLORS.length]
    return markRaw({id, track, color, hidden: false, avgSpeeds,
                    terrainHeights: null, score, takeoff,
                    contentHash: null})
  }
}
