import {describe, it, expect} from 'vitest'
import {pack, unpack} from '../src/share/bundle.js'
import {analyzeIgc} from '../src/analysis/pipeline.js'
import {trailingAvgSpeeds} from '../src/analysis/avgSpeed.js'

const fixtureIgc = [
  'AXXXSAMPLE',
  'HFDTE140709',
  'HFPLTPILOTINCHARGE:Test Pilot',
  'HFGTYGLIDERTYPE:TestWing',
  'B1101355206343N00006198WA0058700558',
  'B1101455206400N00006300WA0060000570',
  'B1102005206500N00006400WA0070000670',
  'B1102155206600N00006500WA0080000770',
  'B1103005206700N00006600WA0070000670',
  'B1103305206800N00006700WA0060000570',
  'B1104005206900N00006800WA0050000470',
  'B1104305207000N00006900WA0040000370',
].join('\n')


const makeFlight = (name = 'a.igc') => {
  const track     = analyzeIgc(fixtureIgc, name)
  const avgSpeeds = trailingAvgSpeeds(track, 300)
  return {track, avgSpeeds, score: null}
}


describe('share bundle v1', () => {
  it('round-trips a single flight', async () => {
    const flights = [makeFlight()]
    const blob = await pack(flights)
    const back = await unpack(blob)
    expect(back).toHaveLength(1)
    expect(back[0].name).toBe('a.igc')
    expect(back[0].plainTrack).toBeTruthy()
    expect(back[0].plainTrack.lat.length).toBe(flights[0].track.lat.length)
    expect(Array.from(back[0].plainTrack.ele))
      .toEqual(Array.from(flights[0].track.ele))
    expect(Array.from(back[0].avgSpeeds))
      .toEqual(Array.from(flights[0].avgSpeeds))
  })

  it('round-trips multiple flights', async () => {
    const flights = [makeFlight('a.igc'), makeFlight('b.igc')]
    const blob = await pack(flights)
    const back = await unpack(blob)
    expect(back).toHaveLength(2)
    expect(back[0].name).toBe('a.igc')
    expect(back[1].name).toBe('b.igc')
  })

  it('preserves score when present', async () => {
    const f = makeFlight()
    f.score = {code: 'tri', icon: 'triangle', name: 'Triangle',
               bonus: 1.4, distance: 5.2, score: 7.3}
    const blob = await pack([f])
    const back = await unpack(blob)
    expect(back[0].score).toEqual(f.score)
  })
})


describe('share bundle legacy compatibility', () => {
  it('reads gzipped JSON {flights: [{name, text}]}', async () => {
    const flights = [{name: 'a.igc', text: 'HFDTE140709\nB...\n'}]
    const stream = new Blob([JSON.stringify({flights})]).stream()
      .pipeThrough(new CompressionStream('gzip'))
    const blob = new Blob([await new Response(stream).arrayBuffer()])
    const back = await unpack(blob)
    expect(back).toEqual(flights)
  })

  it('throws on legacy bundle missing flights array', async () => {
    const stream = new Blob([JSON.stringify({something: 'else'})]).stream()
      .pipeThrough(new CompressionStream('gzip'))
    const blob = new Blob([await new Response(stream).arrayBuffer()])
    await expect(unpack(blob)).rejects.toThrow(/flights/)
  })
})


// Round-trip a v1 bundle through gzip and JSON header mutation. Used to
// simulate older bundles that lack newer fields, exercising the unpack
// reader's forward-compat tolerance.
const mutateV1Header = async (blob, mutate) => {
  const decompressed = blob.stream().pipeThrough(new DecompressionStream('gzip'))
  const buf          = new Uint8Array(await new Response(decompressed).arrayBuffer())
  const dv           = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  const headerStart  = 8 + 4
  const headerLen    = dv.getUint32(8, true)
  const headerJson   = new TextDecoder().decode(buf.subarray(headerStart, headerStart + headerLen))
  const header       = JSON.parse(headerJson)
  mutate(header)
  // Triples in `header.flights[].track[k]` MUST keep pointing at the
  // payload bytes — only optional/scalar fields can be safely stripped.
  const newHeaderBytes  = new TextEncoder().encode(JSON.stringify(header))
  const oldPayloadStart = (headerStart + headerLen + 7) & ~7
  const payload         = buf.subarray(oldPayloadStart)
  const newPayloadStart = (headerStart + newHeaderBytes.length + 7) & ~7
  const out = new Uint8Array(newPayloadStart + payload.length)
  out.set(buf.subarray(0, 8), 0)
  new DataView(out.buffer).setUint32(8, newHeaderBytes.length, true)
  out.set(newHeaderBytes, headerStart)
  out.set(payload, newPayloadStart)
  const recomp = new Blob([out]).stream().pipeThrough(new CompressionStream('gzip'))
  return new Blob([await new Response(recomp).arrayBuffer()])
}


describe('share bundle v1 forward compatibility', () => {
  it('unpacks when score is absent', async () => {
    const blob = await pack([makeFlight()])
    const mutated = await mutateV1Header(blob, h => {
      for (const f of h.flights) delete f.score
    })
    const back = await unpack(mutated)
    expect(back).toHaveLength(1)
    expect(back[0].score).toBeNull()
  })

  it('unpacks when takeoff is absent', async () => {
    const blob = await pack([makeFlight()])
    const mutated = await mutateV1Header(blob, h => {
      for (const f of h.flights) delete f.takeoff
    })
    const back = await unpack(mutated)
    expect(back).toHaveLength(1)
    expect(back[0].takeoff).toBeNull()
  })

  it('unpacks when thermals/glides/dives are absent', async () => {
    const blob = await pack([makeFlight()])
    const mutated = await mutateV1Header(blob, h => {
      for (const f of h.flights) {
        delete f.track.thermals
        delete f.track.glides
        delete f.track.dives
      }
    })
    const back = await unpack(mutated)
    expect(back).toHaveLength(1)
    expect(back[0].plainTrack.thermals).toEqual([])
    expect(back[0].plainTrack.glides).toEqual([])
    expect(back[0].plainTrack.dives).toEqual([])
  })

  it('unpacks when avgSpeeds typed-array entry is absent', async () => {
    const blob = await pack([makeFlight()])
    const mutated = await mutateV1Header(blob, h => {
      for (const f of h.flights) delete f.avgSpeeds
    })
    const back = await unpack(mutated)
    expect(back).toHaveLength(1)
    expect(back[0].avgSpeeds).toBeInstanceOf(Float32Array)
    expect(back[0].avgSpeeds.length).toBe(0)
  })
})
