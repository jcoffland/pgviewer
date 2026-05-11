// Shared base for ribbon-primitive layers (TrackLayer, TracesLayer).
// Owns a single `Ribbon` (Cesium Primitive wrapper), the trail-mode
// state, and the viewer add/remove plumbing. Subclasses implement their
// own build / visibility model.


// Apply a partial trail-mode patch to a trailOpts object. Mutates in
// place if the object survives the patch; returns the new value (which
// is null when trail mode is disabled).
const patchTrailOpts = (trailOpts, {windowS, fadeFrac, enabled}) => {
  if (enabled != null) {
    trailOpts = enabled
      ? (trailOpts || {windowS: 60, fadeFrac: 0.25})
      : null
  }
  if (trailOpts) {
    if (windowS  != null) trailOpts.windowS  = windowS
    if (fadeFrac != null) trailOpts.fadeFrac = fadeFrac
  }
  return trailOpts
}


export class RibbonLayer {
  trailOpts = null
  viewer    = null
  ribbon    = null      // Ribbon instance or null

  constructor(flight, scales, trailOpts = null) {
    this.flight    = flight
    this.scales    = scales
    this.trailOpts = trailOpts
  }

  attach(viewer) {
    this.viewer = viewer
    if (this.ribbon) viewer.scene.primitives.add(this.ribbon.primitive)
  }

  detach() {
    if (this.ribbon && this.viewer)
      try { this.viewer.scene.primitives.remove(this.ribbon.primitive) } catch {}
    this.viewer = null
  }

  setTrailTime(tWall) {
    if (this.ribbon) this.ribbon.setTrailTime(tWall)
  }

  setTrailParams(patch) {
    this.trailOpts = patchTrailOpts(this.trailOpts, patch)
    if (this.ribbon) this.ribbon.applyTrailOpts(this.trailOpts)
  }

  // Swap the current Ribbon for a freshly-built one. `show` is not
  // touched — the subclass owns the visibility decision.
  _replaceRibbon(ribbon) {
    if (this.viewer && this.ribbon)
      try { this.viewer.scene.primitives.remove(this.ribbon.primitive) } catch {}
    this.ribbon = ribbon
    if (this.ribbon) this.ribbon.applyTrailOpts(this.trailOpts)
    if (this.viewer && this.ribbon)
      this.viewer.scene.primitives.add(this.ribbon.primitive)
  }
}
