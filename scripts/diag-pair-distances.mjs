// For each pilot-pair sample used by wind-validate's Test 1, report
// the actual horizontal distance and altitude difference between the
// two pilots at the matched moment. Tells us how "co-located" our
// paired pilots actually are.

import {readFileSync, existsSync} from 'fs'
import {join} from 'path'
import {Worker, isMainThread, parentPort} from 'worker_threads'
import os from 'os'
import {fileURLToPath} from 'url'

const SAMPLE_DT_S    = 15
const MAX_TIME_GAP_S = 5
const R_EARTH        = 6371000
const N_WORKERS      = Math.min(32, os.cpus().length)
const MANIFEST       = 'igc/thermals/manifest.json'


const processThermal = async (thermal, trackFromParsed, IGCParser) => {
  const dist = []  // horizontal distance in meters
  const dalt = []  // altitude difference in meters (signed |Δalt|)
  const dt   = []  // time gap (always ≤ MAX_TIME_GAP_S; sanity check)

  const flights = []
  for (const p of thermal.pilots) {
    if (!p.isClusterMember) continue
    const path = join(thermal.outDir, `${p.pilotId}.igc`)
    if (!existsSync(path)) continue
    try {
      const text   = readFileSync(path, 'utf8')
      const parsed = IGCParser.parse(text, {lenient: true})
      const track  = trackFromParsed(parsed, p.pilotId)
      flights.push({pilotId: p.pilotId, track})
    } catch (e) {/* skip */}
  }

  for (let ai = 0; ai < flights.length; ai++) {
    const A = flights[ai]
    const tA_ = A.track.t
    const latA = A.track.lat, lonA = A.track.lon, eleA = A.track.ele
    if (!tA_) continue
    const cosLat0 = Math.cos(latA[latA.length >> 1])

    for (let bi = ai + 1; bi < flights.length; bi++) {
      const B = flights[bi]
      const tB = B.track.t
      const latB = B.track.lat, lonB = B.track.lon, eleB = B.track.ele
      if (!tB) continue

      let lastT = -Infinity
      for (let i = 0; i < tA_.length; i++) {
        const tA = tA_[i]
        if (tA - lastT < SAMPLE_DT_S) continue
        lastT = tA

        let lo = 0, hi = tB.length
        while (lo < hi) {
          const mid = (lo + hi) >>> 1
          if (tB[mid] < tA) lo = mid + 1; else hi = mid
        }
        let iB
        if (lo == 0)             iB = 0
        else if (lo == tB.length)iB = tB.length - 1
        else iB = (tA - tB[lo - 1] < tB[lo] - tA) ? lo - 1 : lo
        const dtSec = Math.abs(tB[iB] - tA)
        if (dtSec > MAX_TIME_GAP_S) continue

        const dx = (lonB[iB] - lonA[i]) * cosLat0 * R_EARTH
        const dy = (latB[iB] - latA[i]) * R_EARTH
        dist.push(Math.hypot(dx, dy))
        dalt.push(Math.abs(eleB[iB] - eleA[i]))
        dt.push(dtSec)
      }
    }
  }

  return {dist, dalt, dt}
}


if (!isMainThread) {
  const {trackFromParsed} = await import('../src/igc/parser.js')
  const IGCParser = (await import('igc-parser')).default
  parentPort.postMessage({type: 'ready'})
  parentPort.on('message', async msg => {
    if (msg.type == 'task') {
      const r = await processThermal(msg.thermal, trackFromParsed, IGCParser)
      parentPort.postMessage({type: 'result', ...r})
    } else if (msg.type == 'done') {
      process.exit(0)
    }
  })
}


if (!isMainThread) {
  // Worker code already wired above; nothing more to do here.
} else { await main() }

async function main() {
const m = JSON.parse(readFileSync(MANIFEST, 'utf8'))
const thermals = m.picked
console.log(`Computing pair-separation distribution across ${thermals.length} thermals...\n`)

const here  = fileURLToPath(import.meta.url)
const queue = thermals.slice()
const distAll = []
const daltAll = []
const dtAll   = []
const nWorkers = Math.min(N_WORKERS, thermals.length)

await new Promise((resolve, reject) => {
  let live = nWorkers
  const dispatch = w => {
    if (queue.length == 0) {w.postMessage({type: 'done'}); return}
    w.postMessage({type: 'task', thermal: queue.shift()})
  }
  for (let i = 0; i < nWorkers; i++) {
    const w = new Worker(here)
    w.on('message', msg => {
      if (msg.type == 'ready') return dispatch(w)
      if (msg.type == 'result') {
        for (const v of msg.dist) distAll.push(v)
        for (const v of msg.dalt) daltAll.push(v)
        for (const v of msg.dt)   dtAll  .push(v)
        dispatch(w)
      }
    })
    w.on('error', reject)
    w.on('exit', code => {
      if (code != 0) return reject(new Error(`worker exit ${code}`))
      if (--live == 0) resolve()
    })
  }
})

const stats = (arr, label, unit) => {
  arr.sort((a, b) => a - b)
  const n = arr.length
  const pct = q => arr[Math.min(n - 1, Math.floor(n * q))]
  const mean = arr.reduce((a, b) => a + b, 0) / n
  console.log(
    `${label}: n=${n.toLocaleString()}\n` +
    `  min=${arr[0].toFixed(1)} ` +
    `p05=${pct(0.05).toFixed(1)} ` +
    `p25=${pct(0.25).toFixed(1)} ` +
    `med=${pct(0.50).toFixed(1)} ` +
    `p75=${pct(0.75).toFixed(1)} ` +
    `p95=${pct(0.95).toFixed(1)} ` +
    `max=${arr[n - 1].toFixed(1)} ` +
    `mean=${mean.toFixed(1)} ` + unit)
}

console.log()
stats(distAll, 'Horizontal distance', 'm')
stats(daltAll, 'Altitude difference', 'm')
stats(dtAll,   'Time gap',           's')
}
