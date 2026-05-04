// Web Worker entry: parse + analyze + score in one go. Receives
// {id, name, text} and replies with {id, ok, plainTrack, avgSpeeds, score}
// or {id, ok: false, error}.

import IGCParser           from 'igc-parser'
import {trackFromParsed}   from './parser.js'
import {trailingAvgSpeeds} from './avgSpeed.js'
import {computeScore}      from './score.js'


self.onmessage = async e => {
  const {id, name, text} = e.data
  try {
    const parsed    = IGCParser.parse(text, {lenient: true})
    const track     = trackFromParsed(parsed, name)
    const avgSpeeds = trailingAvgSpeeds(track, 300)
    const score     = await computeScore(parsed)
    self.postMessage({
      id, ok: true,
      plainTrack: track.toPlain(),
      avgSpeeds, score,
    })
  } catch (err) {
    self.postMessage({id, ok: false, error: err.message || String(err)})
  }
}
