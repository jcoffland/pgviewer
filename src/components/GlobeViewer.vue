<script>
import {
  BoundingSphere, CameraEventType, Cartesian3, Cartographic, Color,
  HeadingPitchRange, ImageryLayer, KeyboardEventModifier, MapMode2D,
  Math as CesiumMath, Matrix4, Rectangle, ScreenSpaceEventHandler,
  ScreenSpaceEventType, Terrain, Transforms, UrlTemplateImageryProvider,
  Viewer, sampleTerrain, sampleTerrainMostDetailed,
} from 'cesium'
import {aggregateBounds, buildScale, FlightLayer} from '../render/flightLayer.js'


// Pitch (radians) used by all programmatic camera moves. Negative = looking
// down. -45° gives a good compromise between top-down map view and a
// ground-level perspective showing terrain relief.
const CAMERA_PITCH = -CesiumMath.toRadians(45)

// Pitch used when framing an individual metric (thermal / glide / dive).
// 0 = horizontal — looking straight at the item from a level camera so
// the column tilt of a thermal and the slope of a glide / dive read in
// profile rather than from above.
const METRIC_PITCH = 0


// tabLayers field → entity-group name on the FlightLayer.
const TOGGLE_MAP = {
  waypoints: 'task',
  thermals:  'thermals',
  glides:    'glides',
  dives:     'dives',
  route:     'route',
}

// tabLayers field → primitive-group names. Primitive groups are custom
// Cesium geometries (e.g. the oblique thermal cylinders + the per-
// vertex-colored centerline polylines) rather than entities. One flag
// can drive multiple groups; the `thermals` toggle covers both the
// cylinder mesh and the centerline.
const PRIM_TOGGLE_MAP = {
  thermals: ['thermalCylinders', 'thermalCenters'],
}


// Map-imagery provider registry. Each entry is a factory returning a
// Cesium ImageryProvider (or a Promise resolving to one). The user
// picks one for 2D and one for 3D; selections persist via localStorage
// in App.vue.
//
// Tile sources:
//   satellite — Cesium ion world imagery (high-res aerial).
//   topo      — OpenTopoMap; throttled public tiles.
//   osm       — OpenStreetMap standard tiles; ditto.
export const MAP_PROVIDERS = {
  satellite: {
    label: 'Satellite',
    create: () => ImageryLayer.fromWorldImagery({
      maximumAnisotropy: Number.POSITIVE_INFINITY,
    }),
  },
  topo: {
    label: 'OpenTopoMap',
    create: () => new ImageryLayer(new UrlTemplateImageryProvider({
      url:           'https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png',
      subdomains:    ['a', 'b', 'c'],
      maximumLevel:  17,
      credit:        'Map data: © OpenStreetMap, SRTM | Map style: © OpenTopoMap (CC-BY-SA)',
    })),
  },
  osm: {
    label: 'OpenStreetMap',
    create: () => new ImageryLayer(new UrlTemplateImageryProvider({
      url:           'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
      maximumLevel:  19,
      credit:        '© OpenStreetMap contributors',
    })),
  },
}

export const MAP_PROVIDERS_LIST = ['satellite', 'topo', 'osm']


// All-deselected selection map. Passed to non-selected flights' layers
// so they don't show any item-highlight.
const EMPTY_SELECTION = {
  thermal: -1, glide: -1, dive: -1, routeLeg: -1, waypoint: -1,
}


export default {
  props: {
    flights:    {type: Array, required: true},
    selectedId: {default: null},
    selected:   {type: Object, default: () => ({})},

    // {dot, shadow, onlySelected, onlyCores, thermalTraces,
    //  trailMode, trailWindowS} — owned by App.vue's `display` group.
    display:    {type: Object, required: true},

    // {primary, scope} — owned by App.vue's `coloring` group.
    coloring:   {type: Object, required: true},

    // {thermals, glides, dives, route, waypoints} — derived in App.vue
    // from the active bottom-panel tab.
    tabLayers:  {type: Object, required: true},

    hoverTime:  {type: Number, default: null},
    showEmpty:  {type: Boolean, default: true},
    mode2D:     Boolean,
    mapType:    {type: String, default: 'satellite'},
  },

  emits: [
    'terrain-ready', 'item-clicked', 'item-double-clicked',
    'update:mode2D',
  ],

  data() {
    return {
      viewer:        null,
      layers:        new Map(),  // flight id → FlightLayer
      // Persistent hover decoration: one dot per loaded flight, kept
      // and re-shown on each hover frame to avoid flicker from
      // entity creation/destruction.
      hoverDots:     new Map(),  // flight id → Entity
      // In-flight sampleTerrainForFlight calls keyed by flight id, used
      // to dedupe rapid re-selection of the same flight.
      terrainPending: new Map(),
    }
  },

  mounted() {
    const terrain = Terrain.fromWorldTerrain()
    this.terrainReady = new Promise((resolve, reject) => {
      terrain.readyEvent.addEventListener(provider => resolve(provider))
      terrain.errorEvent.addEventListener(err => reject(err))
    })

    this.viewer = new Viewer(this.$refs.container, {
      // Start with no imagery; we add the chosen provider below. Cesium
      // requires *something* though, so pass a translucent black layer
      // as a placeholder that we'll remove.
      baseLayer: false,
      terrain,
      mapMode2D:            MapMode2D.ROTATE,
      baseLayerPicker:      false,
      geocoder:             false,
      homeButton:           false,
      sceneModePicker:      false,
      navigationHelpButton: false,
      animation:            false,
      timeline:             false,
      fullscreenButton:     false,
      infoBox:              false,
      selectionIndicator:   false,
    })
    this.viewer.scene.globe.maximumScreenSpaceError = 0.5
    this.viewer.scene.globe.tileCacheSize           = 10000
    this.viewer.scene.globe.preloadAncestors        = true
    this.viewer.scene.globe.preloadSiblings         = true
    this.viewer.scene.globe.depthTestAgainstTerrain = true
    this.viewer.cesiumWidget.creditContainer.style.display = 'none'

    // Map imagery: layers are created on first use and cached, with
    // only one .show=true at a time. See applyMapProvider.
    this.applyMapProvider()

    // Remember the default rotate event mapping so we can extend it with
    // middle/ctrl-left drag while in 2D and restore on the way out.
    const ssc = this.viewer.scene.screenSpaceCameraController
    this._defaultRotateEvents = ssc.rotateEventTypes
    // Keep the camera back from the ground; very close-up zoom tends to
    // produce z-fighting and brief peeks under unloaded terrain tiles.
    ssc.minimumZoomDistance = 50

    this.applySceneMode()
    this.syncFlights()

    // Disable Cesium's default LEFT_DOUBLE_CLICK behaviour (which sets
    // trackedEntity and animates the camera into orbit). We use double
    // click for "fly to thermal".
    this.viewer.screenSpaceEventHandler.removeInputAction(
      ScreenSpaceEventType.LEFT_DOUBLE_CLICK)

    // Picking: a left-click on any tagged entity selects the
    // corresponding item in the relevant tab; double-click also flies
    // to it. Tagging is uniform: each interactive entity carries
    // `_kind` (e.g. 'thermal' | 'glide' | ...) and `_idx`.
    this.pickHandler = new ScreenSpaceEventHandler(this.viewer.scene.canvas)
    this.pickHandler.setInputAction(e => {
      const item = this._pickItem(e.position)
      if (!item) return
      this.$emit('item-clicked', item)
    }, ScreenSpaceEventType.LEFT_CLICK)
    this.pickHandler.setInputAction(e => {
      const item = this._pickItem(e.position)
      if (!item) return
      this.$emit('item-double-clicked', item)
    }, ScreenSpaceEventType.LEFT_DOUBLE_CLICK)
  },

  beforeUnmount() {
    if (this.pickHandler) this.pickHandler.destroy()
    if (this.viewer) this.viewer.destroy()
  },

  watch: {
    flights:                 {handler: 'syncFlights', deep: false},
    selectedId:              'syncFlights',
    'coloring.primary':      'syncFlights',
    'coloring.scope':        'syncFlights',
    'display.trailMode':     'syncTrailParams',
    'display.trailWindowS':  'syncTrailParams',
    'display.dot':           'syncHover',
    'display.shadow':        'syncVisibility',
    'display.onlySelected':  'syncVisibility',
    'display.onlyCores':     'syncVisibility',
    'display.thermalTraces': 'syncTracesVisibility',
    'tabLayers.thermals':    'syncVisibility',
    'tabLayers.glides':      'syncVisibility',
    'tabLayers.dives':       'syncVisibility',
    'tabLayers.route':       'syncVisibility',
    'tabLayers.waypoints':   'syncVisibility',
    hoverTime:               'syncHover',
    mode2D:                  'applySceneMode',
    mapType:                 'applyMapProvider',
    selected:                {handler: 'syncSelectedAndVisibility', deep: true},
  },

  methods: {
    // Coloring mode for a flight. In 'all' scope every visible flight
    // uses the chosen coloring (useful for comparing thermals across
    // multiple tracks). In 'selected' scope (default) only the selected
    // flight gets the chosen coloring; others render solid.
    coloringFor(f) {
      if (this.coloring.scope == 'all') return this.coloring.primary
      return f.id == this.selectedId ? this.coloring.primary : 'solid_color'
    },

    // The flights array, selection, or coloring changed. Only the truly
    // expensive work (syncVisibility, syncHover, scales rebuild, primitive
    // rebuilds) runs when the underlying structure shifted; routine score
    // and terrain reactive updates short-circuit through the cheap path.
    syncFlights() {
      if (!this.viewer) return

      const present = new Set(this.flights.map(f => f.id))
      let removedAny = false
      for (const id of [...this.layers.keys()])
        if (!present.has(id)) {
          this.layers.get(id).detach(this.viewer)
          this.layers.delete(id)
          const dot = this.hoverDots.get(id)
          if (dot) {this.viewer.entities.remove(dot); this.hoverDots.delete(id)}
          removedAny = true
        }

      // Detect structural changes vs. routine reactive updates (score
      // arrival, terrain heights). Membership change → ids signature
      // shifts. Selection, coloring, or any flight's hidden flag also
      // count as structural since they affect visibility/sync passes.
      const idsSig    = this.flights.map(f => f.id).join(',')
      const hiddenSig = this.flights.map(f => f.hidden ? 1 : 0).join('')
      const structural =
        idsSig                 != this._prevIdsSig    ||
        hiddenSig              != this._prevHiddenSig ||
        this.selectedId        != this._prevSelected  ||
        this.coloring.primary  != this._prevColoring  ||
        this.coloring.scope    != this._prevColoringScope
      const addedAny = this.flights.some(f => !this.layers.has(f.id))

      // Recompute aggregate scales only when the flight set membership
      // changed (since per-flight bounds are immutable after parse).
      if (idsSig != this._prevIdsSig || !this._scales) {
        const bounds = aggregateBounds(this.flights)
        this._scales = {
          climb:    buildScale('climb',    bounds),
          altitude: buildScale('altitude', bounds),
          tec:      buildScale('tec',      bounds),
          speed:    buildScale('speed',    bounds),
          time:     buildScale('time',     bounds),
        }
      }
      const scales = this._scales

      // When membership changed, existing layers need rebuilding *only*
      // if their coloring depends on the aggregate scales. Non-selected
      // flights render with solid_color (scale-independent) so they're
      // skipped here.
      const rebuildAll = removedAny || addedAny
      const added      = []

      const wantTrail = this.display.trailMode
        ? {windowS: this.display.trailWindowS, fadeFrac: 0.25}
        : null

      for (const f of this.flights) {
        const wantKey = this.coloringFor(f)
        let layer = this.layers.get(f.id)
        if (!layer) {
          layer = new FlightLayer(f, scales, wantKey, wantTrail)
          this.layers.set(f.id, layer)
          layer.attach(this.viewer)
          added.push(layer)
        } else {
          layer.scales = scales
          const dependsOnScales = layer.coloringKey != 'solid_color'
                               && layer.coloringKey != 'hidden'
          if (layer.coloringKey != wantKey ||
              (rebuildAll && dependsOnScales))
            layer.rebuildTrack(this.viewer, wantKey)
          // Tracer colors come from the climb scale only — rebuild them
          // only when membership shifted (which is what changes scales),
          // not on every coloring-mode swap.
          if (rebuildAll) layer.rebuildTraces(this.viewer)
          const terrainChanged = layer.flight.terrainHeights != f.terrainHeights
          layer.flight = f
          if (terrainChanged) layer.rebuildShadowWall(this.viewer)
        }
      }

      // Hover and visibility passes are only necessary when structure
      // (membership/selection/coloring) shifted. Routine score/terrain
      // updates leave both unchanged.
      if (structural) {
        this.syncVisibility()
        this.syncHover()
      }
      // Newly-created layers don't have traces enabled by default; push
      // the current toggle state so they appear if it's on.
      if (added.length && this.display.thermalTraces)
        for (const l of added) l.setTracesEnabled(true)
      if (added.length) this.flyToLayers(added)

      // Sample terrain only for the currently-selected flight, on demand.
      // Cached on the flight object after success; future re-selections
      // are no-ops. Avoids the resource-exhaustion burst we'd otherwise
      // hit when many flights load at once.
      this.ensureSelectedTerrain()

      this._prevIdsSig        = idsSig
      this._prevHiddenSig     = hiddenSig
      this._prevSelected      = this.selectedId
      this._prevColoring      = this.coloring.primary
      this._prevColoringScope = this.coloring.scope
    },


    // Trail-mode flag, window, or fade changed. No geometry rebuild —
    // these flow into the GLSL ribbon's uniforms directly. After the
    // params are pushed, syncHover propagates the current cursor time
    // (so freshly enabling the trail snaps to the right moment).
    syncTrailParams() {
      for (const layer of this.layers.values())
        layer.setTrailParams({
          enabled: this.display.trailMode,
          windowS: this.display.trailWindowS,
        })
      this.syncHover()
    },


    // Toggle thermal-traces (Lagrangian parcel projections) on every
    // layer. Builds the heavy traces primitive on first enable for each
    // layer; subsequent toggles are O(1) primitive add/remove.
    syncTracesVisibility() {
      for (const layer of this.layers.values())
        layer.setTracesEnabled(this.display.thermalTraces)
      this.syncHover()
    },


    ensureSelectedTerrain() {
      if (this.selectedId == null) return
      const f = this.flights.find(x => x.id == this.selectedId)
      if (!f) return
      if (f.terrainHeights) return                 // already cached
      if (this.terrainPending.has(f.id)) return    // already in flight
      const p = this.sampleTerrainForFlight(f).finally(() => {
        this.terrainPending.delete(f.id)
      })
      this.terrainPending.set(f.id, p)
    },

    // Sample terrain at ~500 evenly-spaced indices and linearly interpolate
    // to fill all coord indices. Emits terrain-ready when done so the
    // viewer chart can pick up the new heights.
    //
    // Defensive: Cesium's sampleTerrainMostDetailed sometimes resolves
    // with carto[k].height === undefined for individual positions, even
    // when the call as a whole succeeds. Symptom: ground line missing
    // from the altitude chart for some flights. We detect missing
    // samples, retry once, and tolerate stragglers via NaN-aware
    // interpolation (uPlot's spanGaps draws cleanly across NaN).
    async sampleTerrainForFlight(flight) {
      const track = flight.track
      const n = track.lat.length
      if (n < 2) return
      const N = Math.min(500, n)
      const sampleIdx = []
      const carto     = []
      for (let k = 0; k < N; k++) {
        const i = Math.round(k * (n - 1) / (N - 1))
        sampleIdx.push(i)
        carto.push(Cartographic.fromDegrees(track.lonDeg(i), track.latDeg(i)))
      }

      let provider
      try {
        provider = await this.terrainReady
        await sampleTerrainMostDetailed(provider, carto)
      } catch (e) {
        console.warn('terrain sampling failed for', flight.track.filename, e)
        return
      }

      // Count missing samples on the first pass. If any, retry only the
      // failed positions once; many transient misses clear up on retry.
      const missingFirst = []
      for (let k = 0; k < N; k++)
        if (!Number.isFinite(carto[k].height)) missingFirst.push(k)
      if (missingFirst.length) {
        console.warn('terrain: ' + missingFirst.length + '/' + N
          + ' samples missing on first pass for', flight.track.filename,
          '(retrying)')
        const retryCarto = missingFirst.map(k => Cartographic.fromDegrees(
          track.lonDeg(sampleIdx[k]), track.latDeg(sampleIdx[k])))
        try {
          await sampleTerrainMostDetailed(provider, retryCarto)
          for (let j = 0; j < missingFirst.length; j++)
            carto[missingFirst[j]].height = retryCarto[j].height
        } catch (e) {
          console.warn('terrain retry failed:', e)
        }
        let stillMissing = 0
        for (let k = 0; k < N; k++)
          if (!Number.isFinite(carto[k].height)) stillMissing++
        if (stillMissing) console.warn('terrain: ' + stillMissing + '/' + N
          + ' still missing after retry for', flight.track.filename)
      }

      // NaN-aware linear fill. Initialise to NaN so any uncovered slot
      // (or interval bracketed by missing samples) stays a gap rather
      // than reading 0m as if it were sea level.
      const heights = new Float32Array(n)
      heights.fill(NaN)
      for (let k = 0; k < N - 1; k++) {
        const i0 = sampleIdx[k]
        const i1 = sampleIdx[k + 1]
        const h0 = carto[k].height
        const h1 = carto[k + 1].height
        const ok0 = Number.isFinite(h0)
        const ok1 = Number.isFinite(h1)
        if (ok0 && ok1)
          for (let i = i0; i < i1; i++) {
            const t = (i - i0) / (i1 - i0 || 1)
            heights[i] = h0 + (h1 - h0) * t
          }
        else if (ok0) for (let i = i0; i < i1; i++) heights[i] = h0
        else if (ok1) for (let i = i0; i < i1; i++) heights[i] = h1
        // both bad → leave as NaN
      }
      const hLast = carto[N - 1].height
      if (Number.isFinite(hLast)) heights[n - 1] = hLast

      // If absolutely nothing came back, don't emit — leave terrainHeights
      // unset so the next selection of this flight retries from scratch.
      let anyGood = false
      for (let k = 0; k < N; k++)
        if (Number.isFinite(carto[k].height)) {anyGood = true; break}
      if (!anyGood) {
        console.warn('terrain: no usable samples for', flight.track.filename,
          '(will retry on next select)')
        return
      }

      this.$emit('terrain-ready', {id: flight.id, heights})
    },

    syncVisibility() {
      // When showOnlySelected is enabled and a metric is currently
      // active in the unified list, only that one item should be
      // visible across the thermals/glides/dives layers (cylinders
      // included). With nothing selected (metricKind == null) the
      // filter is off and all items show as usual. Other layers
      // (route, waypoints) are unaffected.
      const sel    = this.selected || {}
      const onlyOn = this.display.onlySelected && sel.metricKind != null
      const filter = onlyOn
        ? {kind: sel.metricKind, idx: sel[sel.metricKind]}
        : null
      for (const f of this.flights) {
        const layer = this.layers.get(f.id)
        if (!layer) continue
        const isSelected = f.id == this.selectedId
        layer.setTrackVisible(!f.hidden)
        layer.setShadowVisible(isSelected && this.display.shadow && !this.mode2D)
        // Push selection BEFORE building the thermals group so the
        // colors are right on first render.
        layer.setSelected(isSelected ? this.selected : EMPTY_SELECTION)
        for (const [field, group] of Object.entries(TOGGLE_MAP))
          layer.setEntityGroupVisible(group, isSelected && this.tabLayers[field])
        for (const [field, groups] of Object.entries(PRIM_TOGGLE_MAP))
          for (const group of groups) {
            let v = isSelected && this.tabLayers[field]
            // "Show only cores" hides the cylinder body but keeps the
            // colored centerline polylines visible.
            if (group == 'thermalCylinders' && this.display.onlyCores) v = false
            layer.setPrimitiveGroupVisible(group, v)
          }
        if (isSelected) layer.applyMetricFilter(filter)
      }
    },

    // Push the per-kind selection map into the selected flight's
    // FlightLayer; mutates colors of existing entities (no rebuilds).
    syncSelected() {
      for (const f of this.flights) {
        const layer = this.layers.get(f.id)
        if (!layer) continue
        layer.setSelected(f.id == this.selectedId
          ? this.selected
          : EMPTY_SELECTION)
      }
    },

    // Drop and re-create all thermal-related rendering (center-line +
    // dot + label entities and the per-band cylinder primitives) for
    // every flight that has them built. Used when the active thermal
    // model setting changes — the underlying track.core* arrays now
    // point at different data, so existing entities are stale.
    rebuildThermals() {
      for (const layer of this.layers.values())
        layer.rebuildThermals()
      this.syncVisibility()
    },

    syncSelectedAndVisibility() {
      this.syncSelected()
      this.syncVisibility()
    },

    // Walk the pick result for a screen position and return
    // {kind, idx} of whatever's under the cursor, or null. Looks for
    // `_kind` and `_idx` on the entity (or on the GeometryInstance
    // `id` for cylinder bands).
    _pickItem(pos) {
      if (!pos) return null
      const picked = this.viewer.scene.pick(pos)
      if (!picked) return null
      const id = picked.id
      if (!id) return null
      if (typeof id._kind == 'string' && typeof id._idx == 'number')
        return {kind: id._kind, idx: id._idx}
      return null
    },

    flyToLayers(layers) {
      if (!layers.length) return
      // In top-down ("2D") mode, fit by lat/lon rectangle so the user sees
      // exactly the area covered. In 3D mode the bounding-sphere fit
      // gives a nicer perspective drop-in.
      if (this.mode2D) this.flyToRectangle(layers)
      else {
        const spheres = layers.map(l => l.boundingSphere())
        const union = spheres.reduce(
          (acc, s) => BoundingSphere.union(acc, s), spheres[0])
        this.flyToSphere(union)
      }
    },

    flyToSphere(sphere, heading = 0) {
      const pitch = this.mode2D ? -CesiumMath.PI_OVER_TWO : CAMERA_PITCH
      // range = 0 lets Cesium compute the distance needed to fit the
      // whole sphere in view at the chosen heading/pitch. Cesium's auto
      // fit is conservative; shrinking the input sphere tightens the
      // resulting framing.
      const tight = new BoundingSphere(sphere.center, sphere.radius * 0.85)
      this._orbitCenter = Cartesian3.clone(sphere.center)
      this.viewer.camera.flyToBoundingSphere(tight, {
        duration: 1.0,
        offset:   new HeadingPitchRange(heading, pitch, 0),
      })
    },

    // Orbit the camera around the last flown-to target by deltaHeading
    // radians. Heading increases clockwise viewed from above (Cesium
    // convention: 0 = north, +90 = east). Used by Metrics-tab arrow
    // keys so the pilot can inspect a thermal / glide / dive from
    // every angle without taking over manual navigation.
    orbitBy(deltaHeading) {
      if (!this._orbitCenter || !this.viewer) return
      const cam    = this.viewer.camera
      const center = this._orbitCenter
      // Express camera position in ENU at the orbit center.
      const enu       = Transforms.eastNorthUpToFixedFrame(center)
      const ecefToEnu = Matrix4.inverse(enu, new Matrix4())
      const local     = Matrix4.multiplyByPoint(
        ecefToEnu, cam.positionWC, new Cartesian3())
      // Rotate around local +Z (up) by deltaHeading. Note the sign:
      // a positive Cesium heading delta should move the camera
      // clockwise viewed from above, which means the camera's local
      // (e, n) rotates by -delta in standard math convention.
      const c = Math.cos(-deltaHeading), s = Math.sin(-deltaHeading)
      const rotated = new Cartesian3(
        c * local.x - s * local.y,
        s * local.x + c * local.y,
        local.z)
      const newPos = Matrix4.multiplyByPoint(enu, rotated, new Cartesian3())
      // Recover heading/pitch from the new view direction (camera→center).
      const dir   = Cartesian3.negate(rotated, new Cartesian3())
      const horiz = Math.hypot(dir.x, dir.y)
      const heading = Math.atan2(dir.x, dir.y)
      const pitch   = Math.atan2(dir.z, horiz)
      cam.setView({
        destination: newPos,
        orientation: {heading, pitch, roll: 0},
      })
    },

    // Top-down rectangle fit. Pads the geographic bounds slightly so the
    // tracks aren't flush against the screen edges.
    flyToRectangle(layers) {
      let minLon =  180, maxLon = -180
      let minLat =   90, maxLat =  -90
      const k = 180 / Math.PI
      for (const layer of layers) {
        const track = layer.flight.track
        const lat = track.lat, lon = track.lon
        for (let i = 0; i < lat.length; i++) {
          const ld = lon[i] * k, td = lat[i] * k
          if (ld < minLon) minLon = ld
          if (maxLon < ld) maxLon = ld
          if (td < minLat) minLat = td
          if (maxLat < td) maxLat = td
        }
      }
      const padLon = (maxLon - minLon) * 0.1 || 0.01
      const padLat = (maxLat - minLat) * 0.1 || 0.01
      this.viewer.camera.flyTo({
        destination: Rectangle.fromDegrees(
          minLon - padLon, minLat - padLat,
          maxLon + padLon, maxLat + padLat),
        duration: 1.0,
      })
    },

    applySceneMode() {
      if (!this.viewer) return
      const ssc = this.viewer.scene.screenSpaceCameraController
      ssc.enableTilt = !this.mode2D
      ssc.enableLook = !this.mode2D
      // In 2D, remap MIDDLE_DRAG and CTRL+LEFT_DRAG (which Cesium would
      // otherwise tilt/look with) to rotate gestures so the user can yaw.
      // In 3D, restore the default mapping.
      if (this.mode2D) {
        ssc.rotateEventTypes = [
          CameraEventType.LEFT_DRAG,
          CameraEventType.MIDDLE_DRAG,
          {eventType: CameraEventType.LEFT_DRAG,
           modifier:  KeyboardEventModifier.CTRL},
        ]
      } else
        ssc.rotateEventTypes = this._defaultRotateEvents
      this.syncVisibility()
      this.flyToAll()
    },

    // Switch the active base imagery to the user's chosen provider.
    // Layers are created once on first use and cached: subsequent
    // switches just toggle .show. This avoids the
    // destroyed-while-loading race that imageryLayers.remove(layer,
    // true) can trigger when tile-load queue entries still reference
    // the layer.
    //
    // Provider creation may be async (Cesium ion world imagery returns
    // a Promise<ImageryLayer>); the install closure checks whether its
    // request id is still the desired one before touching layers, so a
    // late-arriving Promise from a superseded request is dropped.
    applyMapProvider() {
      if (!this.viewer) return
      const id  = this.mapType
      const def = MAP_PROVIDERS[id] || MAP_PROVIDERS.satellite
      this._mapDesired = id
      this._mapCache   = this._mapCache || {}
      // Already created? Toggle.
      if (this._mapCache[id]) return this._showOnlyMapLayer(id)
      // Create, cache, then show.
      const result = def.create()
      const install = layer => {
        if (!this.viewer) return                 // unmounted while loading
        // Cache regardless of whether this id is still desired — the
        // layer is valid and we'll likely need it again. Only show it
        // if it's still the desired one.
        this._mapCache[id] = layer
        this.viewer.imageryLayers.add(layer, 0)
        layer.show = false
        if (this._mapDesired == id) this._showOnlyMapLayer(id)
      }
      if (result && typeof result.then == 'function') result.then(install)
      else install(result)
    },

    // Toggle .show across all cached map layers so only `id` is visible.
    _showOnlyMapLayer(id) {
      for (const k of Object.keys(this._mapCache))
        this._mapCache[k].show = (k == id)
    },

    flyToAll() {
      const visible = [...this.layers.values()].filter(l => !l.flight.hidden)
      this.flyToLayers(visible)
    },

    flyToHover() {
      const positions = []
      for (const dot of this.hoverDots.values())
        if (dot.show) positions.push(dot.position.getValue())
      if (!positions.length) return
      this.flyToPoints(positions)
    },


    // Fly to the indexed item of `kind` in `flight`. If currently in
    // 2D mode, exit 2D first (via v-model emit) and defer the fly so
    // it wins over applySceneMode's own flyToAll. Centralises the
    // "click row → frame the right thing in 3D" dispatch so callers
    // (App, bottom panel rows) don't have to know which fly method
    // each kind uses.
    flyToItem(flight, kind, idx) {
      if (this.mode2D) {
        this.$emit('update:mode2D', false)
        this.$nextTick(() => this._dispatchFlyToItem(flight, kind, idx))
      } else this._dispatchFlyToItem(flight, kind, idx)
    },

    _dispatchFlyToItem(flight, kind, idx) {
      if (!flight) return
      const t       = flight.track
      // Takeoff elevation is a sensible "task altitude" heuristic for
      // flyTos that don't carry native elevation (waypoint/route
      // ground anchors), so the camera target doesn't end up
      // underground in mountainous regions.
      const eleHint = t.ele && t.ele.length ? t.ele[0] : 0

      if (kind == 'thermal') {
        const seg = t.thermals?.[idx]
        if (seg) this.flyToThermal(flight, [seg[0], seg[1]], idx)
        return
      }
      if (kind == 'glide' || kind == 'dive') {
        const seg = (kind == 'glide' ? t.glides : t.dives)?.[idx]
        if (seg) this.flyToFixRange(flight, [seg[0], seg[1]])
        return
      }
      if (kind == 'waypoint') {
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
        if (real.length) this.flyToCoords(real, eleHint, {clampToGround: true})
        return
      }
      if (kind == 'routeLeg') {
        // RoutePanel emits a rich payload (point or leg with full
        // coords) so we don't have to re-derive point ↔ leg alignment
        // from a row index. `idx` here is that payload object.
        const off = t.geoidOffset || 0
        const bump = c => ({
          lat: c.lat, lon: c.lon, latDeg: c.latDeg, lonDeg: c.lonDeg,
          ele: c.ele + off,
        })
        let coords, onGround
        if (idx && idx.type == 'point') {
          coords   = [bump(idx.coord)]
          // S/E sit on terrain; clamp so they don't end up ~50m
          // underground (orthometric track.ele vs ellipsoidal Cesium).
          // Interior turnpoints and leg endpoints are in-air.
          onGround = idx.kind == 'takeoff' || idx.kind == 'landing'
        } else if (idx && idx.type == 'leg') {
          coords   = [bump(idx.a), bump(idx.b)]
          onGround = false
        } else return
        this.flyToCoords(coords, eleHint, {clampToGround: onGround})
      }
    },


    // Sample the pilot's track over fix range [a, b] into Cartesian3
    // points, ~64 evenly spaced. Used by all flyTo* methods that frame
    // a slice of the flight.
    _trackPoints(flight, a, b) {
      const t = flight.track
      const off = t.geoidOffset || 0
      const points = []
      const stride = Math.max(1, Math.floor((b - a + 1) / 64))
      for (let i = a; i <= b; i += stride) {
        const lonDeg = t.lon[i] * 180 / Math.PI
        const latDeg = t.lat[i] * 180 / Math.PI
        points.push(Cartesian3.fromDegrees(lonDeg, latDeg, t.ele[i] + off))
      }
      return points
    },


    // {center, radius} bounding spheres for each thermal in the
    // flight, optionally excluding one by index. Used as obstacles for
    // the camera-position search so the camera doesn't end up inside
    // another thermal column.
    _thermalObstacles(flight, exceptIdx) {
      const t = flight.track
      const out = []
      if (!t.thermals) return out
      const off  = t.geoidOffset || 0
      const toDeg = 180 / Math.PI
      for (let s = 0; s < t.thermals.length; s++) {
        if (s == exceptIdx) continue
        const [a, b] = t.thermals[s]
        const pts = []
        // 4 horizontal corners at min/max altitude — enough to enclose
        // the cylinder loosely, cheap to compute.
        let lonMin = Infinity, lonMax = -Infinity
        let latMin = Infinity, latMax = -Infinity
        let eleMin = Infinity, eleMax = -Infinity
        let any = false
        for (let i = a; i <= b; i++) {
          const lo = t.lon[i], la = t.lat[i], el = t.ele[i]
          if (lo < lonMin) lonMin = lo
          if (lonMax < lo) lonMax = lo
          if (la < latMin) latMin = la
          if (latMax < la) latMax = la
          if (el < eleMin) eleMin = el
          if (eleMax < el) eleMax = el
          any = true
        }
        if (!any) continue
        for (const lo of [lonMin, lonMax])
          for (const la of [latMin, latMax])
            for (const el of [eleMin, eleMax])
              pts.push(Cartesian3.fromDegrees(lo * toDeg, la * toDeg, el + off))
        const sphere = BoundingSphere.fromPoints(pts)
        out.push({center: sphere.center, radius: sphere.radius})
      }
      return out
    },

    // Fit a thermal segment [a, b] of the given flight in the camera
    // view. Sampled points: pilot fixes inside the segment plus the 8
    // corners of the thermal cylinders' lat/lon/ele bounding box, so
    // the column's full footprint is framed (not just the pilot
    // track, which can sit off-center within the cylinders). Side-on
    // view (pitch 0°) and extra margin so the camera pulls back.
    // Heading is chosen by flyToPoints' obstacle search to avoid
    // putting the camera inside terrain or another thermal column.
    flyToThermal(flight, range, idx = -1) {
      if (!flight || !range) return
      const [a, b] = range
      const t = flight.track
      const points = this._trackPoints(flight, a, b)
      // Cylinder bbox: walk fixes with valid core data, accumulate
      // (coreLon ± r, coreLat ± r, ele) bounds, push 8 corners.
      const R_E = 6371000
      let lonMin = Infinity, lonMax = -Infinity
      let latMin = Infinity, latMax = -Infinity
      let eleMin = Infinity, eleMax = -Infinity
      let any = false
      for (let i = a; i <= b; i++) {
        const cx = t.coreX ? t.coreX[i] : NaN
        const cy = t.coreY ? t.coreY[i] : NaN
        const r  = t.coreRadius ? t.coreRadius[i] : NaN
        if (!Number.isFinite(cx) || !Number.isFinite(cy)) continue
        if (!Number.isFinite(r)) continue
        const cosLat  = Math.cos(t.lat[i])
        const coreLon = t.lon[i] + cx / (R_E * cosLat)
        const coreLat = t.lat[i] + cy / R_E
        const dLon    = r / (R_E * cosLat)
        const dLat    = r / R_E
        if (coreLon - dLon < lonMin) lonMin = coreLon - dLon
        if (lonMax < coreLon + dLon) lonMax = coreLon + dLon
        if (coreLat - dLat < latMin) latMin = coreLat - dLat
        if (latMax < coreLat + dLat) latMax = coreLat + dLat
        if (t.ele[i] < eleMin) eleMin = t.ele[i]
        if (eleMax < t.ele[i]) eleMax = t.ele[i]
        any = true
      }
      if (any) {
        const toDeg = 180 / Math.PI
        const off   = t.geoidOffset || 0
        for (const lo of [lonMin, lonMax])
          for (const la of [latMin, latMax])
            for (const el of [eleMin, eleMax])
              points.push(Cartesian3.fromDegrees(
                lo * toDeg, la * toDeg, el + off))
      }
      const obstacles = this._thermalObstacles(flight, idx)
      this.flyToPoints(points, METRIC_PITCH, 1.6, obstacles)
    },


    // Fit a generic fix range [a, b] (glide / dive segment). No
    // cylinder augmentation; just frame the pilot track with a small
    // extra margin so the line isn't clipped at the edges. All
    // thermals are obstacles since none of them are the target.
    flyToFixRange(flight, range) {
      if (!flight || !range) return
      const points = this._trackPoints(flight, range[0], range[1])
      const obstacles = this._thermalObstacles(flight, -1)
      this.flyToPoints(points, METRIC_PITCH, 1.2, obstacles)
    },


    // Frame an array of Coord objects (lat/lon in radians). Used for
    // waypoints and route legs where there's no underlying fix range.
    // - `eleHint` is a constant altitude applied to points without
    //   their own ele.
    // - `clampToGround: true` ignores ele/eleHint and asynchronously
    //   samples terrain so each point sits on the surface (matches
    //   billboards drawn with heightReference: CLAMP_TO_GROUND). Used
    //   for declared waypoints where the IGC C-record altitude is
    //   usually 0/missing and the icon is drawn on terrain.
    // Coords at null island are filtered out (sentinels for "no
    // turnpoint declared" in IGC C-records). Uses
    // BoundingSphere.fromPoints so legs of arbitrary length frame
    // correctly.
    flyToCoords(coords, eleHint = 0, opts = {}) {
      if (!coords || !coords.length) return
      const real = coords.filter(c => c.lat != 0 || c.lon != 0)
      if (!real.length) return
      if (opts.clampToGround) {
        this._flyToCoordsClamped(real, eleHint)
        return
      }
      const points = real.map(c => Cartesian3.fromDegrees(
        c.lonDeg, c.latDeg, c.ele != null ? c.ele : eleHint))
      this._flyToPointsAsSphere(points)
    },

    // Async terrain-sample variant. Awaits the world-terrain provider
    // ready, then samples with a fixed level. Using sampleTerrain with
    // a level instead of sampleTerrainMostDetailed avoids Cesium's
    // availability-tree edge case that crashes the renderer when
    // sampling far outside any pre-loaded coverage. Failures fall back
    // to flying at the takeoff-elevation hint rather than not flying.
    async _flyToCoordsClamped(coords, eleHint) {
      const carto = coords.map(c => Cartographic.fromRadians(c.lon, c.lat))
      try {
        const provider = await this.terrainReady
        if (!this.viewer) return
        // Level 11 ≈ 19m horizontal resolution, plenty for camera
        // framing without hammering tile fetches.
        await sampleTerrain(provider, 11, carto)
      } catch (e) {
        for (const cg of carto) cg.height = eleHint
      }
      if (!this.viewer) return
      const points = carto.map(cg => Cartesian3.fromRadians(
        cg.longitude, cg.latitude, cg.height || eleHint))
      this._flyToPointsAsSphere(points)
    },

    _flyToPointsAsSphere(points) {
      const sphere = BoundingSphere.fromPoints(points)
      // Single-point BoundingSphere has radius 0; expand so the camera
      // doesn't end up on top of the point.
      if (sphere.radius < 100) sphere.radius = 1000
      // Choose camera heading perpendicular to the points' principal
      // axis in local east-north so the elongated dimension spreads
      // across the screen rather than into/out of it. Without this,
      // a long north-south leg viewed from heading=0 gets clipped at
      // the bottom because the FOV's vertical extent is smaller than
      // its horizontal extent (and made narrower still by the pitch).
      this.flyToSphere(sphere, this._headingForPoints(points, sphere.center))
    },

    // PCA on the (east, north) projection of `points` around `center`.
    // Returns a heading in radians (0 = north, +x = east) such that
    // the points' principal axis is perpendicular to the view
    // direction. Falls back to 0 when the points are collinear or
    // single.
    _headingForPoints(points, center) {
      if (points.length < 2) return 0
      const enuToEcef = Transforms.eastNorthUpToFixedFrame(center)
      const ecefToEnu = Matrix4.inverse(enuToEcef, new Matrix4())
      let see = 0, snn = 0, sen = 0
      for (const p of points) {
        const v = Matrix4.multiplyByPoint(ecefToEnu, p, new Cartesian3())
        see += v.x * v.x; snn += v.y * v.y; sen += v.x * v.y
      }
      // Eigenvector of largest eigenvalue of [[see, sen], [sen, snn]].
      const tr   = see + snn
      const det  = see * snn - sen * sen
      const disc = Math.sqrt(Math.max(0, tr * tr / 4 - det))
      const lam  = tr / 2 + disc
      let axisE  = sen
      let axisN  = lam - see
      const len = Math.hypot(axisE, axisN)
      if (len < 1e-6) return 0
      axisE /= len; axisN /= len
      // Heading 0 = +north (y), increasing east (x). Look perpendicular
      // to the principal axis so the spread is across the screen.
      return Math.atan2(-axisN, axisE)
    },

    // Fit a set of 3D points in the camera view at fixed pitch -45°.
    // Heading is chosen so the points spread along screen-x (PCA on the
    // east/north plane). Range is computed from the actual FOV so all
    // points fit with a small margin.
    //
    // When `obstacles` is provided (an array of {center, radius}; may
    // be empty), the function additionally searches around the
    // centroid for a heading whose camera position is above terrain
    // (sampled live) and outside every obstacle sphere. This avoids
    // the camera ending up inside a mountain or inside another
    // thermal cylinder. The search picks the acceptable heading
    // closest to the PCA-derived default. When no candidate passes,
    // the default is used as-is. Marked async because terrain
    // sampling is async.
    async flyToPoints(points, pitchOverride = null, marginScale = 1,
                      obstacles = null) {
      if (!points.length) return

      // Centroid in ECEF.
      const centroid = points.reduce(
        (a, p) => Cartesian3.add(a, p, new Cartesian3()),
        new Cartesian3())
      Cartesian3.divideByScalar(centroid, points.length, centroid)

      // ENU basis at centroid, then convert points to local (e, n, u).
      const enuToEcef = Transforms.eastNorthUpToFixedFrame(centroid)
      const ecefToEnu = Matrix4.inverse(enuToEcef, new Matrix4())
      const local = points.map(p => Matrix4.multiplyByPoint(
        ecefToEnu, p, new Cartesian3()))

      // PCA on the 2D (e, n) projection to find the principal axis.
      let see = 0, snn = 0, sen = 0
      for (const v of local) {see += v.x * v.x; snn += v.y * v.y; sen += v.x * v.y}
      // Eigenvector of largest eigenvalue of [[see, sen], [sen, snn]].
      const tr   = see + snn
      const det  = see * snn - sen * sen
      const disc = Math.sqrt(Math.max(0, tr * tr / 4 - det))
      const lam  = tr / 2 + disc
      let axisE  = sen
      let axisN  = lam - see
      const axisLen = Math.hypot(axisE, axisN)
      if (axisLen < 1e-6) {axisE = 0; axisN = 1}
      else                {axisE /= axisLen; axisN /= axisLen}
      // Heading = perpendicular to the principal axis, so points spread
      // across the screen rather than into/out of it. Cesium heading is
      // measured from north (y), increasing east (x).
      const defaultHeading = Math.atan2(-axisN, axisE)

      // Camera basis in local ENU. Pitch follows current top-down toggle:
      // -90° in 2D mode, -45° otherwise. Callers may override (e.g. the
      // metric flyTos pass METRIC_PITCH = 0 — a level camera looking
      // straight at the item — so the column tilt or segment slope
      // reads in profile rather than from above).
      let pitch
      if (pitchOverride != null) pitch = pitchOverride
      else if (this.mode2D)      pitch = -CesiumMath.PI_OVER_TWO
      else                       pitch = CAMERA_PITCH
      const cp = Math.cos(pitch), sp = Math.sin(pitch)
      const ch = Math.cos(defaultHeading), sh = Math.sin(defaultHeading)
      // Cesium's HeadingPitchRange: heading 0 = +y (north), pitch 0 = horizontal,
      // negative pitch = looking down. View direction (camera→target) in ENU:
      const view  = new Cartesian3(sh * cp,  ch * cp,  sp)
      const right = new Cartesian3(ch,      -sh,        0)
      // up = right × view
      const upVec = Cartesian3.cross(right, view, new Cartesian3())

      // Cesium's fov applies to the larger viewport dimension.
      const cam    = this.viewer.camera
      const fov    = cam.frustum.fov
      const aspect = cam.frustum.aspectRatio || 1
      const tanLarger  = Math.tan(fov / 2)
      const tanSmaller = aspect >= 1 ? tanLarger / aspect : tanLarger * aspect
      const tanH = aspect >= 1 ? tanLarger : tanSmaller
      const tanV = aspect >= 1 ? tanSmaller : tanLarger

      // For each point, compute screen offsets and depth (relative to centroid)
      // and the range needed so the point sits at the FOV edge.
      const MARGIN = 1.05 * marginScale
      let needed = 0
      for (const v of local) {
        const sx = Cartesian3.dot(v, right)
        const sy = Cartesian3.dot(v, upVec)
        const sz = Cartesian3.dot(v, view)
        const rx = Math.abs(sx) * MARGIN / tanH + sz
        const ry = Math.abs(sy) * MARGIN / tanV + sz
        if (needed < rx) needed = rx
        if (needed < ry) needed = ry
      }
      // Sanity floor — for a single point or tightly clustered points the
      // computation can yield a tiny range; keep the camera at least 100m back.
      if (needed < 100) needed = 100

      // Optional obstacle-aware heading pick.
      let heading = defaultHeading
      if (obstacles)
        heading = await this._pickGoodCameraHeading(
          centroid, defaultHeading, pitch, needed, obstacles, enuToEcef)

      const sphere = new BoundingSphere(centroid, 0)
      this._orbitCenter = Cartesian3.clone(centroid)
      this.viewer.camera.flyToBoundingSphere(sphere, {
        duration: 1.0,
        offset:   new HeadingPitchRange(heading, pitch, needed),
      })
    },

    // Search around `centroid` for a camera heading whose position is
    // above terrain and outside all `obstacles` (each {center, radius}
    // in ECEF). Returns the acceptable candidate closest to
    // `defaultHeading`, or `defaultHeading` if none qualify. `enuToEcef`
    // is the ENU-to-ECEF basis matrix at centroid (passed in to avoid
    // recomputing).
    async _pickGoodCameraHeading(centroid, defaultHeading, pitch, range,
                                 obstacles, enuToEcef) {
      const N = 16
      const cp = Math.cos(pitch), sp = Math.sin(pitch)
      // Camera offset (target → camera) in local ENU for heading h:
      //   offset = (-r·cos(p)·sin(h), -r·cos(p)·cos(h), -r·sin(p))
      // (derived from Cesium's HeadingPitchRange convention: at h=0,
      // p=0 the camera is south of target on the horizon).
      const camPositions = []
      const camAlts      = []
      const carto        = []
      for (let k = 0; k < N; k++) {
        const h  = (k / N) * 2 * Math.PI
        const sh = Math.sin(h), ch = Math.cos(h)
        const local = new Cartesian3(-range * cp * sh,
                                     -range * cp * ch,
                                     -range * sp)
        const pos = Matrix4.multiplyByPoint(enuToEcef, local, new Cartesian3())
        camPositions.push(pos)
        const cg = Cartographic.fromCartesian(pos)
        camAlts.push(cg.height)        // ellipsoidal camera altitude
        cg.height = 0                  // sampleTerrain overwrites this
        carto.push(cg)
      }

      // Sample terrain at all candidate camera lat/lons in one batch.
      try {
        const provider = await this.terrainReady
        if (provider) await sampleTerrain(provider, 11, carto)
      } catch (e) {
        // If sampling fails, all heights stay 0 (sea level). The check
        // below will then reject only candidates that are themselves
        // below 0; not perfect but a safe-ish fallback.
      }

      const TERRAIN_MARGIN  = 50    // m; camera must clear terrain
      const OBSTACLE_MARGIN = 200   // m beyond an obstacle's own radius

      const acceptable = []
      for (let k = 0; k < N; k++) {
        const terrAlt = Number.isFinite(carto[k].height) ? carto[k].height : 0
        if (camAlts[k] < terrAlt + TERRAIN_MARGIN) continue
        let blocked = false
        for (const o of obstacles) {
          const d = Cartesian3.distance(camPositions[k], o.center)
          if (d < o.radius + OBSTACLE_MARGIN) {blocked = true; break}
        }
        if (blocked) continue
        const h = (k / N) * 2 * Math.PI
        let d = Math.abs(h - defaultHeading)
        // Wrap to shortest signed delta on the circle.
        if (Math.PI < d) d = 2 * Math.PI - d
        acceptable.push({h, d})
      }
      if (!acceptable.length) return defaultHeading
      acceptable.sort((a, b) => a.d - b.d)
      return acceptable[0].h
    },

    // Update the persistent hover decoration without destroying entities.
    // One dot per loaded flight is kept around and toggled via .show.
    // Mutating properties in place avoids creation/destruction flicker.
    // Also pushes the current wall-clock time into each trail-mode layer
    // so the GLSL fade tracks the hover cursor.
    syncHover() {
      if (!this.viewer) return
      const visit = new Set()

      if (this.hoverTime != null && this.flights.length) {
        for (const f of this.flights) {
          const t  = (this.hoverTime + f.track.dayOffset) | 0
          // Always push the trail time — even if the cursor is outside this
          // pilot's track, the shader will discard everything correctly.
          const layer = this.layers.get(f.id)
          if (layer) layer.setTrailTime(t)
          const tt = f.track.t
          if (t < tt[0] || tt[tt.length - 1] < t) continue
          const c = f.track.coordAt(new Date(t * 1000))
          const off = f.track.geoidOffset || 0
          const pos = Cartesian3.fromDegrees(c.lonDeg, c.latDeg, c.ele + off)

          // Pilot dot — create or update.
          let dot = this.hoverDots.get(f.id)
          if (!dot) {
            dot = this.viewer.entities.add({
              point: {
                pixelSize:    10,
                color:        Color.fromCssColorString(f.color),
                disableDepthTestDistance: Number.POSITIVE_INFINITY,
              },
            })
            this.hoverDots.set(f.id, dot)
          }
          dot.position = pos
          dot.show     = this.display.dot
          visit.add(f.id)
        }
      }

      // Hide dots whose flight wasn't visited this frame, or globally if
      // the showDot toggle is off.
      for (const [id, dot] of this.hoverDots)
        if (!visit.has(id) || !this.display.dot) dot.show = false
    },
  },
}
</script>


<template lang="pug">
.globe-viewer
  .empty(v-if='showEmpty && !flights.length') {{ $t('Drop one or more IGC files to begin.') }}
  .container(ref='container')
</template>


<style lang="stylus">
.globe-viewer
  position relative
  height 100%
  width 100%

  .container
    position absolute
    inset 0

  .empty
    position absolute
    inset 0
    display flex
    align-items center
    justify-content center
    color #ddd
    font-size 22px
    text-shadow 0 0 8px rgba(0, 0, 0, 0.95), 0 0 2px rgba(0, 0, 0, 0.95)
    pointer-events none
    z-index 2
</style>
