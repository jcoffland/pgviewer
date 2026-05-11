// Shared helpers for the trail-mode uniforms on a ribbon Primitive.
// Both TrackLayer and TracesLayer use the same uniform names exposed by
// `_pgvRibbonMaterial` and the same time origin `_pgvRibbonT0`.


// Push trailOpts onto the primitive's uniforms in one shot. trailOpts =
// null means "trail mode off"; an object {windowS, fadeFrac} enables it.
export const applyTrailOpts = (prim, trailOpts) => {
  if (!prim || !prim._pgvRibbonMaterial) return
  const u = prim._pgvRibbonMaterial.uniforms
  if (trailOpts) {
    u.windowS      = trailOpts.windowS
    u.fadeFrac     = trailOpts.fadeFrac
    u.trailEnabled = 1
  } else {
    u.trailEnabled = 0
  }
}


// Update the currentTime uniform to (tWall − T0). Wall-clock time so
// the fragment shader can compare against a per-vertex epoch.
export const setTrailTime = (prim, tWall) => {
  if (!prim || !prim._pgvRibbonMaterial) return
  prim._pgvRibbonMaterial.uniforms.currentTime = tWall - prim._pgvRibbonT0
}


// Apply a partial {windowS, fadeFrac, enabled} patch to both trailOpts
// (in-place mutation, or replace with null when disabled) and the
// primitive's uniforms. Returns the new trailOpts.
export const updateTrailOpts = (
  prim, trailOpts, {windowS, fadeFrac, enabled},
) => {
  if (enabled != null) {
    trailOpts = enabled
      ? (trailOpts || {windowS: 60, fadeFrac: 0.25})
      : null
  }
  if (trailOpts) {
    if (windowS  != null) trailOpts.windowS  = windowS
    if (fadeFrac != null) trailOpts.fadeFrac = fadeFrac
  }
  if (prim && prim._pgvRibbonMaterial) {
    const u = prim._pgvRibbonMaterial.uniforms
    if (enabled  != null) u.trailEnabled = enabled ? 1 : 0
    if (windowS  != null) u.windowS      = windowS
    if (fadeFrac != null) u.fadeFrac     = fadeFrac
  }
  return trailOpts
}
