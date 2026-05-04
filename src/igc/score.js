// XContest-style XC scoring for one IGC flight.
//
// Wraps igc-xc-score's solver (vendored under ./xc/). The solver expects
// igc-parser's output shape; pass that in directly. The solver is a
// generator yielding successively better candidate solutions; we drive
// the iterator manually so we capture the final value even when the
// solver completes without yielding (in which case it `return`s the
// optimum, which for-of would skip).
//
// Returns null when scoring isn't possible (e.g. too few fixes, no
// closed solution).
import {solver, scoringRules} from './xc/index.js'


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


export const computeScore = async parsed => {
  const result = await runSolver(parsed)
  if (!result || !result.scoreInfo) return null
  const rule = result.opt.scoring
  return {
    code:     rule.code,
    icon:     ICON_BY_CODE[rule.code] || 'free',
    name:     rule.name,
    bonus:    rule.multiplier,
    distance: result.scoreInfo.distance,  // km
    score:    result.score,                // points
  }
}
