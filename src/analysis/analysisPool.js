// Worker pool driving analysisWorker.js. One job per IGC file: parse,
// analyze, and score; returns everything together. Spreads jobs across
// up to MAX_WORKERS workers; queues further jobs when all are busy.

import {Track} from './track.js'
import AnalysisWorker from './analysisWorker.js?worker'

const MAX_WORKERS = Math.min(
  (typeof navigator != 'undefined' && navigator.hardwareConcurrency) || 2,
  4)

const workers = []          // {worker, idle}
const queue   = []          // pending {payload, resolve, reject}
let nextId    = 0
const inflight = new Map()  // id -> {resolve, reject, worker}


const onMessage = e => {
  const {id, ok, plainTrack, avgSpeeds, score, takeoff, error} = e.data
  const pending = inflight.get(id)
  if (!pending) return
  inflight.delete(id)
  pending.worker.idle = true
  if (ok) pending.resolve({
    track: Track.fromPlain(plainTrack), avgSpeeds, score, takeoff,
  })
  else    pending.reject(new Error(error))
  drain()
}


const onError = err => {
  // Reject all in-flight; reset the pool. Workers will be respawned on
  // next demand.
  for (const p of inflight.values()) p.reject(err)
  inflight.clear()
  for (const w of workers) w.worker.terminate()
  workers.length = 0
}


const spawn = () => {
  const worker = new AnalysisWorker()
  worker.onmessage = onMessage
  worker.onerror   = onError
  const entry = {worker, idle: true}
  workers.push(entry)
  return entry
}


// Pick an idle worker or spawn one up to MAX_WORKERS. Returns null if
// every worker slot is busy.
const pickWorker = () => {
  for (const w of workers) if (w.idle) return w
  if (workers.length < MAX_WORKERS) return spawn()
  return null
}


// Send as many queued jobs as there are idle workers.
const drain = () => {
  while (queue.length) {
    const w = pickWorker()
    if (!w) return
    const job = queue.shift()
    w.idle = false
    const id = nextId++
    inflight.set(id, {resolve: job.resolve, reject: job.reject, worker: w})
    w.worker.postMessage({id, ...job.payload})
  }
}


// Parse + analyze + score one IGC file in a worker. Resolves to
// {track, avgSpeeds, score, takeoff}.
export const loadInWorker = (name, text) => new Promise((resolve, reject) => {
  queue.push({payload: {name, text}, resolve, reject})
  drain()
})
