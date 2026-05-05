<script>
import {
  BoundingSphere, CameraEventType, Cartesian3, Cartographic, Color,
  HeadingPitchRange, ImageryLayer, KeyboardEventModifier, MapMode2D,
  Math as CesiumMath, Matrix4, Rectangle, Terrain, Transforms,
  UrlTemplateImageryProvider, Viewer, sampleTerrainMostDetailed,
} from 'cesium'
import {aggregateBounds, buildScale, FlightLayer} from '../render/flightRender.js'


// Pitch (radians) used by all programmatic camera moves. Negative = looking
// down. -45° gives a good compromise between top-down map view and a
// ground-level perspective showing terrain relief.
const CAMERA_PITCH = -CesiumMath.toRadians(45)


// UI flag → entity-group name on the FlightLayer.
const TOGGLE_MAP = {
  showWaypoints: 'task',
  showThermals:  'thermals',
  showGlides:    'glides',
  showDives:     'dives',
  showRoute:     'route',
}

// UI flag → primitive-group name. Primitive groups are custom Cesium
// geometries (e.g. the oblique thermal cylinders) rather than entities.
const PRIM_TOGGLE_MAP = {
  showThermals: 'thermalCylinders',
}


export default {
  props: {
    flights:           {type: Array, required: true},
    selectedId:        {default: null},
    primaryColoring:   {type: String, default: 'climb'},
    showShadow:        Boolean,
    showWaypoints:     Boolean,
    showThermals:      Boolean,
    showGlides:        Boolean,
    showDives:         Boolean,
    showRoute:         Boolean,
    hoverTime:         {type: Number, default: null},
    showEmpty:         {type: Boolean, default: true},
    mode2D:            Boolean,
  },

  emits: ['terrain-ready'],

  data() {
    return {
      viewer:        null,
      layers:        new Map(),  // flight id → FlightLayer
      hoverEntities: [],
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
      baseLayer: ImageryLayer.fromWorldImagery({
        maximumAnisotropy: Number.POSITIVE_INFINITY,  // GPU max
      }),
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

    // Topo basemap, layered on top of the satellite when 2D mode is on.
    // OpenTopoMap is XContest's basemap of choice; tiles are public but
    // throttled, so this is appropriate for a small viewer.
    this.topoLayer = this.viewer.imageryLayers.addImageryProvider(
      new UrlTemplateImageryProvider({
        url:                'https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png',
        subdomains:         ['a', 'b', 'c'],
        maximumLevel:       17,
        credit:             'Map data: © OpenStreetMap, SRTM | Map style: © OpenTopoMap (CC-BY-SA)',
      }))
    this.topoLayer.show = this.mode2D

    // Remember the default rotate event mapping so we can extend it with
    // middle/ctrl-left drag while in 2D and restore on the way out.
    const ssc = this.viewer.scene.screenSpaceCameraController
    this._defaultRotateEvents = ssc.rotateEventTypes
    // Keep the camera back from the ground; very close-up zoom tends to
    // produce z-fighting and brief peeks under unloaded terrain tiles.
    ssc.minimumZoomDistance = 50

    this.applySceneMode()
    this.syncFlights()
  },

  beforeUnmount() {
    if (this.viewer) this.viewer.destroy()
  },

  watch: {
    flights:           {handler: 'syncFlights', deep: false},
    selectedId:        'syncFlights',
    primaryColoring:   'syncFlights',
    showShadow:        'syncVisibility',
    showWaypoints:     'syncVisibility',
    showThermals:      'syncVisibility',
    showGlides:        'syncVisibility',
    showDives:         'syncVisibility',
    showRoute:         'syncVisibility',
    hoverTime:         'syncHover',
    mode2D:            'applySceneMode',
  },

  methods: {
    // Coloring mode for a flight: the user-chosen primary mode if it's
    // the selected flight, otherwise plain solid color.
    coloringFor(f) {
      return f.id == this.selectedId ? this.primaryColoring : 'solid_color'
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
          removedAny = true
        }

      // Detect structural changes vs. routine reactive updates (score
      // arrival, terrain heights). Membership change → ids signature
      // shifts. Selection, coloring, or any flight's hidden flag also
      // count as structural since they affect visibility/sync passes.
      const idsSig    = this.flights.map(f => f.id).join(',')
      const hiddenSig = this.flights.map(f => f.hidden ? 1 : 0).join('')
      const structural =
        idsSig             != this._prevIdsSig    ||
        hiddenSig          != this._prevHiddenSig ||
        this.selectedId    != this._prevSelected  ||
        this.primaryColoring != this._prevColoring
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

      for (const f of this.flights) {
        const wantKey = this.coloringFor(f)
        let layer = this.layers.get(f.id)
        if (!layer) {
          layer = new FlightLayer(f, scales, wantKey)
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
      if (added.length) this.flyToLayers(added)

      // Sample terrain only for the currently-selected flight, on demand.
      // Cached on the flight object after success; future re-selections
      // are no-ops. Avoids the resource-exhaustion burst we'd otherwise
      // hit when many flights load at once.
      this.ensureSelectedTerrain()

      this._prevIdsSig    = idsSig
      this._prevHiddenSig = hiddenSig
      this._prevSelected  = this.selectedId
      this._prevColoring  = this.primaryColoring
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
      for (const f of this.flights) {
        const layer = this.layers.get(f.id)
        if (!layer) continue
        const isSelected = f.id == this.selectedId
        layer.setTrackVisible(!f.hidden)
        layer.setShadowVisible(isSelected && this.showShadow && !this.mode2D)
        for (const [flag, group] of Object.entries(TOGGLE_MAP))
          layer.setEntityGroupVisible(group, isSelected && this[flag])
        for (const [flag, group] of Object.entries(PRIM_TOGGLE_MAP))
          layer.setPrimitiveGroupVisible(group, isSelected && this[flag])
      }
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

    flyToSphere(sphere) {
      const pitch = this.mode2D ? -CesiumMath.PI_OVER_TWO : CAMERA_PITCH
      // range = 0 lets Cesium compute the distance needed to fit the
      // whole sphere in view at the chosen heading/pitch. Cesium's auto
      // fit is conservative; shrinking the input sphere tightens the
      // resulting framing.
      const tight = new BoundingSphere(sphere.center, sphere.radius * 0.85)
      this.viewer.camera.flyToBoundingSphere(tight, {
        duration: 1.0,
        offset:   new HeadingPitchRange(0, pitch, 0),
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
      this.topoLayer.show = this.mode2D
      this.syncVisibility()
      this.flyToAll()
    },

    flyToAll() {
      const visible = [...this.layers.values()].filter(l => !l.flight.hidden)
      this.flyToLayers(visible)
    },

    flyToHover() {
      if (!this.hoverEntities.length) return
      const positions = this.hoverEntities.map(e => e.position.getValue())
      this.flyToPoints(positions)
    },

    // Fit a set of 3D points in the camera view at fixed pitch -45°.
    // Heading is chosen so the points spread along screen-x (PCA on the
    // east/north plane). Range is computed from the actual FOV so all
    // points fit with a small margin.
    flyToPoints(points) {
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
      const heading = Math.atan2(-axisN, axisE)

      // Camera basis in local ENU. Pitch follows current top-down toggle:
      // -90° in 2D mode, -45° otherwise.
      const pitch = this.mode2D ? -CesiumMath.PI_OVER_TWO : CAMERA_PITCH
      const cp = Math.cos(pitch), sp = Math.sin(pitch)
      const ch = Math.cos(heading), sh = Math.sin(heading)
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
      const MARGIN = 1.05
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

      const sphere = new BoundingSphere(centroid, 0)
      this.viewer.camera.flyToBoundingSphere(sphere, {
        duration: 1.0,
        offset:   new HeadingPitchRange(heading, pitch, needed),
      })
    },

    syncHover() {
      for (const e of this.hoverEntities) this.viewer.entities.remove(e)
      this.hoverEntities = []
      if (this.hoverTime == null || !this.flights.length) return
      // hoverTime is time-of-day (seconds since the chart's shared
      // midnight). Convert to absolute per flight via track.dayOffset.
      for (const f of this.flights) {
        const t  = (this.hoverTime + f.track.dayOffset) | 0
        const tt = f.track.t
        if (t < tt[0] || tt[tt.length - 1] < t) continue
        const c = f.track.coordAt(new Date(t * 1000))
        this.hoverEntities.push(this.viewer.entities.add({
          position: Cartesian3.fromDegrees(c.lonDeg, c.latDeg, c.ele),
          point: {
            pixelSize:    10,
            color:        Color.fromCssColorString(f.color),
            outlineColor: Color.WHITE,
            outlineWidth: 1,
            disableDepthTestDistance: Number.POSITIVE_INFINITY,
          },
        }))
      }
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
