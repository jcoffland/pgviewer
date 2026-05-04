import {describe, it, expect} from 'vitest'
import {pack, unpack} from '../src/share/bundle.js'
import {parseIgc} from '../src/igc/parser.js'
import {trailingAvgSpeeds} from '../src/igc/avgSpeed.js'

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
  const track     = parseIgc(fixtureIgc, name)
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
