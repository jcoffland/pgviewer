// Tiny dispatcher around a single Web Worker that runs IGC parse +
// analysis. Multiple flights can be in flight; each call is matched to
// its response by `id`. Falls back gracefully on browsers without
// worker support.

import {Track} from './track.js'
import ParseWorker from './parseWorker.js?worker'

let worker  = null
let nextId  = 0
const inflight = new Map()  // id -> {resolve, reject}


const ensureWorker = () => {
  if (worker) return worker
  worker = new ParseWorker()
  worker.onmessage = e => {
    const {id, ok, plainTrack, avgSpeeds, error} = e.data
    const pending = inflight.get(id)
    if (!pending) return
    inflight.delete(id)
    if (ok) pending.resolve({track: Track.fromPlain(plainTrack), avgSpeeds})
    else    pending.reject(new Error(error))
  }
  worker.onerror = err => {
    // Reject all in-flight requests; this typically means the worker
    // bundle itself failed to load.
    for (const p of inflight.values()) p.reject(err)
    inflight.clear()
    worker = null
  }
  return worker
}


// Parse the IGC text in a worker. Resolves to {track, avgSpeeds}.
export const parseInWorker = (name, text) => new Promise((resolve, reject) => {
  const w  = ensureWorker()
  const id = nextId++
  inflight.set(id, {resolve, reject})
  w.postMessage({id, name, text})
})
