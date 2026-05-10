// Naive baseline. Ignores all spatial structure: each thermal-segment fix's
// "core" is set to the pilot's own position, with strength = the pilot's
// measured netto rate and a fixed 300m radius. When evaluated as
// W·exp(-ρ²/R²) at another pilot's position this gives a Gaussian bump
// around B's location with B's measured climb as the peak — i.e. "I'm
// climbing at W right now and assume the surrounding ~300m of air is
// climbing in the same Gaussian envelope".
//
// Used as a floor reference in thermal-validate.mjs: any real position-
// based model has to beat naive to demonstrate it's recovering position-
// dependent information rather than just the gross thermal-on/off signal.

const SINK_CONST = 1.5
const R_FIXED    = 300


export const estimateCoreNaive = track => {
  const n = track.lat.length
  const coreX        = new Float32Array(n).fill(NaN)
  const coreY        = new Float32Array(n).fill(NaN)
  const coreStrength = new Float32Array(n).fill(NaN)
  const coreRadius   = new Float32Array(n).fill(NaN)
  const coreVar      = new Float32Array(n).fill(NaN)
  const coreResid    = new Float32Array(n).fill(NaN)

  if (track.thermals) {
    const climb = track.climb
    for (const seg of track.thermals) {
      const [a, b] = seg
      for (let i = a; i <= b; i++) {
        const c = climb[i]
        if (!Number.isFinite(c)) continue
        coreX[i]        = 0
        coreY[i]        = 0
        coreStrength[i] = c + SINK_CONST
        coreRadius[i]   = R_FIXED
        coreVar[i]      = 1               // unit weight; renderer requires > 0
        coreResid[i]    = 0
      }
    }
  }

  track.coreX = coreX; track.coreY = coreY
  track.coreStrength = coreStrength; track.coreRadius = coreRadius
  track.coreVar = coreVar; track.coreResid = coreResid
}
