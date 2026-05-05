// Pack/unpack a set of flights as a gzipped binary bundle.
//
// Wire format (v1):
//   [8 bytes magic+ver: 'PGV1' + 0x00000000]
//   [4 bytes header JSON length, LE uint32]
//   [N bytes header JSON, UTF-8]
//   [pad to 8-byte boundary]
//   [binary payload: typed arrays back-to-back]
//
// Header JSON describes layout: each flight has byte offsets/lengths for
// its lat/lon/ele/t/s/speed/climb/tec/progress/avgSpeeds, plus inline
// scalars and small structures (bounds, thermals/glides/dives, score,
// metadata). The whole thing is then gzipped.
//
// Legacy format (read-only): gzipped JSON {flights: [{name, text}]}.
// Detected by sniffing the first byte of the decompressed buffer: '['
// (legacy JSON) vs 'P' (PGV1 magic).

const MIME    = 'application/octet-stream'
const MAGIC   = new Uint8Array([0x50, 0x47, 0x56, 0x31, 0, 0, 0, 0])  // PGV1\0\0\0\0
const TYPE_F64 = 'f64'
const TYPE_F32 = 'f32'

const TA_CTOR = {[TYPE_F64]: Float64Array, [TYPE_F32]: Float32Array}

const TRACK_F64 = ['lat', 'lon', 't']
const TRACK_F32 = ['ele', 's', 'speed', 'climb', 'tec', 'progress',
                   'windX', 'windY', 'windVar', 'airSpeed',
                   'coreX', 'coreY', 'coreStrength', 'coreRadius', 'coreVar',
                   'coreResid']


// flights: [flight, ...] where each flight has track + avgSpeeds + score.
// Returns Blob (gzipped binary).
export const pack = async flights => {
  const arrays = []  // {kind, offset, length} placeholder; offset filled below
  const header = {flights: []}

  for (const f of flights) {
    const t = f.track
    const flightHdr = {
      name: t.filename || '',
      track: {
        dayOffset:       t.dayOffset,
        pilotName:       t.pilotName,
        gliderType:      t.gliderType,
        gliderId:        t.gliderId,
        device:          t.device,
        remark:          t.remark,
        declaration:     t.declaration,
        elevationData:   t.elevationData,
        totalDzPositive: t.totalDzPositive,
        maxDzPositive:   t.maxDzPositive,
        thermals:        t.thermals,
        glides:          t.glides,
        dives:           t.dives,
        bounds: {
          ele:   t.bounds.ele.tuple(),
          t:     t.bounds.t.tuple(),
          speed: t.bounds.speed.tuple(),
          climb: t.bounds.climb.tuple(),
          tec:   t.bounds.tec.tuple(),
        },
      },
      score:   f.score   || null,
      takeoff: f.takeoff || null,
    }
    for (const k of TRACK_F64) {
      arrays.push({kind: TYPE_F64, src: t[k]})
      flightHdr.track[k] = arrays.length - 1  // placeholder; rewritten to [off,len,type]
    }
    for (const k of TRACK_F32) {
      arrays.push({kind: TYPE_F32, src: t[k]})
      flightHdr.track[k] = arrays.length - 1
    }
    arrays.push({kind: TYPE_F32, src: f.avgSpeeds})
    flightHdr.avgSpeeds = arrays.length - 1
    header.flights.push(flightHdr)
  }

  // Lay out arrays back-to-back, 8-byte aligned.
  let payloadLen = 0
  const layout = []
  for (const a of arrays) {
    const off = align8(payloadLen)
    payloadLen = off + a.src.byteLength
    layout.push({offset: off, length: a.src.byteLength, type: a.kind})
  }
  // Resolve placeholder indices into [offset, length, type] triples.
  let i = 0
  for (const fh of header.flights) {
    for (const k of TRACK_F64) fh.track[k] = layoutTriple(layout[i++])
    for (const k of TRACK_F32) fh.track[k] = layoutTriple(layout[i++])
    fh.avgSpeeds = layoutTriple(layout[i++])
  }

  const headerJson  = JSON.stringify(header)
  const headerBytes = new TextEncoder().encode(headerJson)
  const headerStart = MAGIC.length + 4
  const payloadStart = align8(headerStart + headerBytes.length)
  const totalLen = payloadStart + payloadLen

  const out = new Uint8Array(totalLen)
  out.set(MAGIC, 0)
  new DataView(out.buffer).setUint32(MAGIC.length, headerBytes.length, true)
  out.set(headerBytes, headerStart)
  for (let j = 0; j < arrays.length; j++) {
    const a = arrays[j]
    const view = new Uint8Array(a.src.buffer, a.src.byteOffset, a.src.byteLength)
    out.set(view, payloadStart + layout[j].offset)
  }

  const stream = new Blob([out]).stream().pipeThrough(new CompressionStream('gzip'))
  const buf    = await new Response(stream).arrayBuffer()
  return new Blob([buf], {type: MIME})
}


// Returns either a v1 array of analyzed-flight records (each with track,
// avgSpeeds, score) or a legacy array of {name, text} records. Caller
// distinguishes by presence of `text` vs `track` on each entry.
export const unpack = async blob => {
  const stream = blob.stream().pipeThrough(new DecompressionStream('gzip'))
  const buf    = new Uint8Array(await new Response(stream).arrayBuffer())
  if (buf.length < 4) throw new Error('share bundle truncated')

  // Sniff: '[' is legacy JSON; 'P' is PGV1.
  if (buf[0] == 0x5b /* [ */ || buf[0] == 0x7b /* { */) return unpackLegacy(buf)
  if (buf[0] == MAGIC[0] && buf[1] == MAGIC[1] &&
      buf[2] == MAGIC[2] && buf[3] == MAGIC[3]) return unpackV1(buf)
  throw new Error('share bundle unrecognized format')
}


const layoutTriple = ({offset, length, type}) => [offset, length, type]


const align8 = n => (n + 7) & ~7


const unpackLegacy = bytes => {
  const obj = JSON.parse(new TextDecoder().decode(bytes))
  if (!obj || !Array.isArray(obj.flights))
    throw new Error('share bundle missing flights array')
  return obj.flights
}


const unpackV1 = bytes => {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const headerStart = MAGIC.length + 4
  const headerLen   = dv.getUint32(MAGIC.length, true)
  const headerJson  = new TextDecoder().decode(
    bytes.subarray(headerStart, headerStart + headerLen))
  const header = JSON.parse(headerJson)
  if (!header || !Array.isArray(header.flights))
    throw new Error('share bundle missing flights array')

  const payloadStart = align8(headerStart + headerLen)

  // view(triple, defaultType) materialises a typed array from the
  // payload. If `triple` is missing (e.g. a future field that this older
  // bundle didn't carry), returns an empty typed array of `defaultType`.
  const view = (triple, defaultType) => {
    if (!triple) return new (TA_CTOR[defaultType])(0)
    const [off, len, type] = triple
    const Ctor = TA_CTOR[type]
    if (!Ctor) throw new Error('unknown typed-array type: ' + type)
    // Copy out: the payload is borrowed memory (gzip output buffer), and
    // we want the typed array to outlive this scope. Slicing copies.
    const start = payloadStart + off
    return new Ctor(bytes.buffer.slice(
      bytes.byteOffset + start, bytes.byteOffset + start + len))
  }

  return header.flights.map(fh => {
    const th = fh.track
    const plainTrack = {
      dayOffset:       th.dayOffset,
      filename:        fh.name,
      pilotName:       th.pilotName    || null,
      gliderType:      th.gliderType   || null,
      gliderId:        th.gliderId     || null,
      device:          th.device       || null,
      remark:          th.remark       || null,
      declaration:     th.declaration  || null,
      elevationData:   th.elevationData,
      totalDzPositive: th.totalDzPositive,
      maxDzPositive:   th.maxDzPositive,
      thermals:        th.thermals || [],
      glides:          th.glides   || [],
      dives:           th.dives    || [],
      bounds: {
        ele:   th.bounds.ele,
        t:     th.bounds.t,
        speed: th.bounds.speed,
        climb: th.bounds.climb,
        tec:   th.bounds.tec,
        // bounds.time rebuilt from bounds.t
        time:  [new Date(th.bounds.t[0] * 1000), new Date(th.bounds.t[1] * 1000)],
      },
    }
    for (const k of TRACK_F64) plainTrack[k] = view(th[k], TYPE_F64)
    for (const k of TRACK_F32) plainTrack[k] = view(th[k], TYPE_F32)
    return {
      name:      fh.name,
      plainTrack,
      avgSpeeds: view(fh.avgSpeeds, TYPE_F32),
      score:     fh.score   || null,
      takeoff:   fh.takeoff || null,
    }
  })
}
