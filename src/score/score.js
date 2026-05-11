// XContest-style XC scoring for one IGC flight.
//
// Wraps the vendored igc-xc-score solver (sibling files in this
// directory). The solver expects igc-parser's output shape; pass that
// in directly. The solver is a generator yielding successively better
// candidate solutions; we drive the iterator manually so we capture
// the final value even when the solver completes without yielding (in
// which case it `return`s the optimum, which for-of would skip).
//
// Returns null when scoring isn't possible (e.g. too few fixes, no
// closed solution).
import {solver, scoringRules} from './index.js'


// Maps the scoring rule's `code` to our local icon key.
const ICON_BY_CODE = {od: 'free', tri: 'triangle', fai: 'fai'}


const runSolver = async parsed => {
  const it = solver(parsed, scoringRules.XContest, {})
  let result = null
  let i = 0
  while (true) {
    const step = it.next()
    if (step.value !== undefined) result = step.value
    if (step.done) break
    if (++i % 50 == 0) await new Promise(res => setTimeout(res, 0))
  }
  return result
}


// Resolve a solver Point's altitude from the original fixes. The solver
// stores .r as the source fix index; fall back to gpsAltitude or
// pressureAltitude depending on availability.
const eleAt = (fixes, point) => {
  const f = fixes[point.r]
  if (!f) return 0
  return f.gpsAltitude || f.pressureAltitude || 0
}


// Extract route geometry from a solver result for rendering. Returns
// {legs, tps} where each leg is {a:{lon,lat,ele}, b:{lon,lat,ele}} and
// each tp is the same point shape. Returns null when the solver didn't
// produce a usable route.
//
// The XContest solver always emits 4 raw legs (START→TP1, TP1→TP2,
// TP2→TP3, TP3→FINISH). For triangles (`tri`, `fai`) we discard the
// launch and landing bookends and append a synthetic closing leg
// TP3→TP1, giving the three legs that define the triangle shape. Free
// flights (`od`) keep all four legs.
export const extractRoute = (result, fixes, ruleCode) => {
  const legs = result.scoreInfo && result.scoreInfo.legs
  if (!legs || !legs.length) return null
  const pt = p => ({lon: +p.x, lat: +p.y, ele: eleAt(fixes, p)})
  const tps = Array.isArray(result.scoreInfo.tp)
    ? result.scoreInfo.tp.map(pt) : []
  let outLegs
  if ((ruleCode == 'tri' || ruleCode == 'fai') && legs.length == 4
      && 3 <= tps.length) {
    outLegs = [
      {a: tps[0], b: tps[1]},
      {a: tps[1], b: tps[2]},
      {a: tps[2], b: tps[0]},
    ]
  } else
    outLegs = legs.map(l => ({a: pt(l.start), b: pt(l.finish)}))
  return {legs: outLegs, tps}
}


export const computeScore = async parsed => {
  const result = await runSolver(parsed)
  if (!result || !result.scoreInfo) return null
  const rule = result.opt.scoring
  return {
    code:     rule.code,
    icon:     ICON_BY_CODE[rule.code] || 'free',
    name:     rule.name,
    bonus:    rule.multiplier,
    distance: result.scoreInfo.distance,
    score:    result.score,
    route:    extractRoute(result, parsed.fixes || [], rule.code),
  }
}
