// Web Worker entry: parse + analyze an IGC file off the main thread.
// Receives {id, name, text}; replies with {id, ok, plainTrack, avgSpeeds}
// or {id, ok: false, error}. The `id` is echoed so the caller can match
// requests to responses.

import {parseIgc} from './parser.js'
import {trailingAvgSpeeds} from './avgSpeed.js'

self.onmessage = e => {
  const {id, name, text} = e.data
  try {
    const track     = parseIgc(text, name)
    const avgSpeeds = trailingAvgSpeeds(track, 300)
    self.postMessage({id, ok: true, plainTrack: track.toPlain(), avgSpeeds})
  } catch (err) {
    self.postMessage({id, ok: false, error: err.message || String(err)})
  }
}
