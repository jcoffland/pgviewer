// Diagnostic: does |wind| correlate with climb rate within thermals?
//
// The "thermal momentum" hypothesis predicts smaller in-column wind for
// stronger updrafts (the column resists the ambient flow). The pure-
// kinematic explanation has |wind| independent of climb — only the
// trajectory tilt changes because dz/dt grows with climb.
//
// For every fix in every snippet's thermal segments, accumulate
// (climb, |wind|) and bin by climb. Lower mean |wind| in higher-climb
// buckets supports the momentum hypothesis.
//
// Usage: node scripts/wind-vs-climb.mjs [--manifest PATH]

import {readFileSync, existsSync} from 'fs'
import {join} from 'path'
import {Worker, isMainThread, parentPort} from 'worker_threads'
import os from 'os'
import {fileURLToPath} from 'url'


const DEFAULT_MAN = 'igc/thermals/manifest.json'
const N_WORKERS   = Math.min(32, os.cpus().length)


// Climb-rate buckets (m/s, raw climb — not netto). `mid` is the
// representative climb value used for the Pearson approximation.
const BUCKETS = [
  {label: '   < 0   ', min: -Infinity, max: 0,     mid: -0.5},
  {label: ' 0.0-0.5 ', min:  0,        max: 0.5,   mid:  0.25},
  {label: ' 0.5-1.0 ', min:  0.5,      max: 1.0,   mid:  0.75},
  {label: ' 1.0-1.5 ', min:  1.0,      max: 1.5,   mid:  1.25},
  {label: ' 1.5-2.0 ', min:  1.5,      max: 2.0,   mid:  1.75},
  {label: ' 2.0-3.0 ', min:  2.0,      max: 3.0,   mid:  2.5 },
  {label: ' 3.0-4.0 ', min:  3.0,      max: 4.0,   mid:  3.5 },
  {label: ' 4.0-5.0 ', min:  4.0,      max: 5.0,   mid:  4.5 },
  {label: ' 5.0-7.0 ', min:  5.0,      max: 7.0,   mid:  6.0 },
  {label: '   > 7.0 ', min:  7.0,      max: Infinity, mid: 8.0},
]


const newBag = () => ({n: 0, sumW: 0, sumW2: 0})

const mergeBag = (a, b) => ({
  n:     a.n     + b.n,
  sumW:  a.sumW  + b.sumW,
  sumW2: a.sumW2 + b.sumW2,
})


const newPearson = () => ({
  n: 0, sumX: 0, sumY: 0, sumXX: 0, sumYY: 0, sumXY: 0,
})

const mergePearson = (a, b) => ({
  n:     a.n     + b.n,
  sumX:  a.sumX  + b.sumX,
  sumY:  a.sumY  + b.sumY,
  sumXX: a.sumXX + b.sumXX,
  sumYY: a.sumYY + b.sumYY,
  sumXY: a.sumXY + b.sumXY,
})

const pearson = s => {
  if (s.n < 3) return null
  const mx = s.sumX / s.n, my = s.sumY / s.n
  const cov = s.sumXY / s.n - mx * my
  const vx  = s.sumXX / s.n - mx * mx
  const vy  = s.sumYY / s.n - my * my
  if (vx <= 0 || vy <= 0) return null
  return cov / Math.sqrt(vx * vy)
}


// Process one thermal: parse every pilot's snippet, accumulate (climb,
// |wind|) into the climb-bucket bag and into raw-Pearson sums. Also
// returns the day key (`${comp}/${task}`) so the main thread can group
// per-day stats. minWind filters out fixes where |wind| < minWind so the
// momentum signature isn't drowned out by calm-air fixes (which have no
// wind to resist).
const processThermal = async (thermal, trackFromParsed, IGCParser, minWind) => {
  const bags = BUCKETS.map(newBag)
  const pear = newPearson()
  for (const p of thermal.pilots) {
    const igcPath = join(thermal.outDir, `${p.pilotId}.igc`)
    let track
    try {
      const text = readFileSync(igcPath, 'utf8')
      const parsed = IGCParser.parse(text, {lenient: true})
      track = trackFromParsed(parsed, p.pilotId)
    } catch (e) {continue}
    if (!track.thermals || !track.windX) continue
    for (const seg of track.thermals) {
      const [a, b] = seg
      for (let i = a; i <= b; i++) {
        const c  = track.climb[i]
        const wx = track.windX[i]
        const wy = track.windY[i]
        if (!Number.isFinite(c) || !Number.isFinite(wx) || !Number.isFinite(wy))
          continue
        const w = Math.sqrt(wx * wx + wy * wy)
        if (w < minWind) continue
        for (let bi = 0; bi < BUCKETS.length; bi++) {
          if (c >= BUCKETS[bi].min && c < BUCKETS[bi].max) {
            bags[bi].n++
            bags[bi].sumW  += w
            bags[bi].sumW2 += w * w
            break
          }
        }
        pear.n++
        pear.sumX  += c
        pear.sumY  += w
        pear.sumXX += c * c
        pear.sumYY += w * w
        pear.sumXY += c * w
      }
    }
  }
  return {bags, pear, dayKey: `${thermal.comp}/${thermal.task}`}
}


// Persistent worker.
if (!isMainThread) {
  const {trackFromParsed} = await import('../src/igc/parser.js')
  const IGCParser = (await import('igc-parser')).default
  parentPort.postMessage({type: 'ready'})
  parentPort.on('message', async msg => {
    if (msg.type == 'task') {
      const r = await processThermal(msg.thermal, trackFromParsed, IGCParser,
                                     msg.minWind)
      parentPort.postMessage({type: 'result', ...r})
    } else if (msg.type == 'done') {
      process.exit(0)
    }
  })
}


// ─── Main thread ─────────────────────────────────────────────────────────
const parseArgs = () => {
  const out = {manifest: DEFAULT_MAN, minWind: 3}
  const argv = process.argv.slice(2)
  for (let i = 0; i < argv.length; i++) {
    if      (argv[i] == '--manifest') out.manifest = argv[++i]
    else if (argv[i] == '--min-wind') out.minWind  = +argv[++i]
    else throw new Error(`unknown flag: ${argv[i]}`)
  }
  return out
}


const runWorkerPool = async (thermals, minWind) => {
  const here  = fileURLToPath(import.meta.url)
  const queue = thermals.slice()
  const pooled = BUCKETS.map(newBag)
  const pooledPear = newPearson()
  const byDay = new Map()  // dayKey → {pear, bags}
  const nWorkers = Math.min(N_WORKERS, thermals.length)
  return new Promise((resolve, reject) => {
    let liveWorkers = nWorkers
    const dispatch = w => {
      if (queue.length == 0) {w.postMessage({type: 'done'}); return}
      const next = queue.shift()
      w.postMessage({type: 'task', thermal: next, minWind})
    }
    for (let i = 0; i < nWorkers; i++) {
      const w = new Worker(here)
      w.on('message', msg => {
        if (msg.type == 'ready') return dispatch(w)
        if (msg.type == 'result') {
          for (let bi = 0; bi < BUCKETS.length; bi++)
            pooled[bi] = mergeBag(pooled[bi], msg.bags[bi])
          Object.assign(pooledPear, mergePearson(pooledPear, msg.pear))
          let day = byDay.get(msg.dayKey)
          if (!day) {
            day = {pear: newPearson(), bags: BUCKETS.map(newBag)}
            byDay.set(msg.dayKey, day)
          }
          Object.assign(day.pear, mergePearson(day.pear, msg.pear))
          for (let bi = 0; bi < BUCKETS.length; bi++)
            day.bags[bi] = mergeBag(day.bags[bi], msg.bags[bi])
          dispatch(w)
        }
      })
      w.on('error', reject)
      w.on('exit', code => {
        if (code != 0) return reject(new Error(`worker exit ${code}`))
        if (--liveWorkers == 0) resolve({pooled, pooledPear, byDay})
      })
    }
  })
}


const main = async () => {
  const args = parseArgs()
  if (!existsSync(args.manifest)) {
    console.error(`manifest not found: ${args.manifest}`)
    process.exit(1)
  }
  const m = JSON.parse(readFileSync(args.manifest, 'utf8'))
  const thermals = m.picked
  console.log(`Scanning ${thermals.length} thermals from ${args.manifest}` +
              `  (filter: |wind| >= ${args.minWind} m/s)`)
  const t0 = Date.now()

  const {pooled, pooledPear, byDay} = await runWorkerPool(thermals, args.minWind)

  const dt = ((Date.now() - t0) / 1000).toFixed(1)
  console.log(`Done in ${dt}s.\n`)

  console.log('1. |wind| (m/s) by climb-rate bucket — pooled across all in-thermal fixes:')
  console.log('')
  console.log('  climb (m/s)        n      mean|wind|     std|wind|')
  let total = 0
  for (const b of pooled) total += b.n
  for (let bi = 0; bi < BUCKETS.length; bi++) {
    const b = pooled[bi]
    if (!b.n) {
      console.log(`  ${BUCKETS[bi].label}      0          --             --`)
      continue
    }
    const mean = b.sumW / b.n
    const variance = Math.max(0, b.sumW2 / b.n - mean * mean)
    const std = Math.sqrt(variance)
    const pct = (b.n / total * 100).toFixed(1)
    console.log(
      `  ${BUCKETS[bi].label}  ${b.n.toString().padStart(8)}` +
      `  (${pct.padStart(4)}%)  ` +
      `${mean.toFixed(2).padStart(7)}        ${std.toFixed(2).padStart(7)}`)
  }
  const rPooled = pearson(pooledPear)
  console.log('')
  console.log(`  Pooled Pearson r(climb, |wind|) over ${pooledPear.n} fixes = ${rPooled?.toFixed(3) ?? '--'}`)
  console.log('  (negative ⇒ momentum signature; positive ⇒ stronger thermals on windier days)')

  // Per-day analysis — controls for between-day environmental variation.
  console.log('')
  console.log(`2. Per-day Pearson r (within ${byDay.size} comp/task days):`)
  console.log('')
  console.log('  day                                       n   meanWind   r(climb,|w|)')
  const dayRows = []
  for (const [key, d] of byDay) {
    const r = pearson(d.pear)
    const meanW = d.pear.n ? d.pear.sumY / d.pear.n : null
    dayRows.push({key, n: d.pear.n, meanW, r})
  }
  dayRows.sort((a, b) => (a.r ?? 0) - (b.r ?? 0))
  for (const row of dayRows) {
    const r = row.r == null ? '--' : row.r.toFixed(3)
    const w = row.meanW == null ? '--' : row.meanW.toFixed(2)
    console.log(
      `  ${row.key.padEnd(38)}  ${row.n.toString().padStart(6)}` +
      `  ${w.padStart(6)}      ${r.padStart(7)}`)
  }

  // Distribution stats over per-day r values.
  const rs = dayRows.map(d => d.r).filter(r => r != null)
  if (rs.length) {
    rs.sort((a, b) => a - b)
    const mean = rs.reduce((a, b) => a + b, 0) / rs.length
    const median = rs[Math.floor(rs.length / 2)]
    const neg = rs.filter(r => r < 0).length
    const pos = rs.filter(r => r > 0).length
    console.log('')
    console.log(`  Per-day r distribution: mean=${mean.toFixed(3)}  ` +
                `median=${median.toFixed(3)}  ` +
                `min=${rs[0].toFixed(3)}  ` +
                `max=${rs[rs.length-1].toFixed(3)}`)
    console.log(`  Days with negative r: ${neg}/${rs.length} (${(neg/rs.length*100).toFixed(0)}%)  ` +
                `positive: ${pos}/${rs.length} (${(pos/rs.length*100).toFixed(0)}%)`)
  }
}


if (isMainThread) main().catch(e => {console.error(e); process.exit(1)})
