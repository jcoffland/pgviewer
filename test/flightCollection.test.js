import {describe, it, expect} from 'vitest'
import {markRaw} from 'vue'
import {FlightCollection} from '../src/flights/flightCollection.js'


// Build a minimal flight stub for state-management tests. Skips the
// parse pipeline entirely — we're testing the collection's own logic,
// not analysis.
const stubFlight = (id, {hidden = false, thermalModels = null} = {}) => {
  const track = {thermalModels}
  return markRaw({id, track, color: '#ff0000', hidden,
                  avgSpeeds: null, terrainHeights: null,
                  score: null, takeoff: null, contentHash: null})
}


// Convenience: skip the loader plumbing by feeding flights directly
// into FlightCollection's reactive ref.
const fcWithFlights = (...flights) => {
  const fc = new FlightCollection()
  fc.flights.value = flights
  return fc
}


describe('FlightCollection — selection / mutation', () => {
  it('starts empty with no selection', () => {
    const fc = new FlightCollection()
    expect(fc.flights.value).toEqual([])
    expect(fc.selectedFlightId.value).toBe(null)
    expect(fc.selectedFlight).toBe(null)
    expect(fc.parseErrors.value).toEqual([])
  })

  it('select() updates selectedFlightId and selectedFlight', () => {
    const fc = fcWithFlights(stubFlight(1), stubFlight(2))
    fc.select(2)
    expect(fc.selectedFlightId.value).toBe(2)
    expect(fc.selectedFlight.id).toBe(2)
  })

  it('toggleHidden() flips the `hidden` flag in place by id', () => {
    const fc = fcWithFlights(stubFlight(1, {hidden: false}),
                             stubFlight(2, {hidden: false}))
    fc.toggleHidden(1)
    expect(fc.flights.value.find(f => f.id == 1).hidden).toBe(true)
    expect(fc.flights.value.find(f => f.id == 2).hidden).toBe(false)
    fc.toggleHidden(1)
    expect(fc.flights.value.find(f => f.id == 1).hidden).toBe(false)
  })

  it('patch() merges fields into the matching flight only', () => {
    const fc = fcWithFlights(stubFlight(1), stubFlight(2))
    fc.patch(1, {terrainHeights: [10, 20]})
    expect(fc.flights.value.find(f => f.id == 1).terrainHeights).toEqual([10, 20])
    expect(fc.flights.value.find(f => f.id == 2).terrainHeights).toBe(null)
  })

  it('remove() drops the flight; reselects neighbour when removed was selected', () => {
    const fc = fcWithFlights(stubFlight(1), stubFlight(2), stubFlight(3))
    fc.select(2)
    fc.remove(2)
    expect(fc.flights.value.map(f => f.id)).toEqual([1, 3])
    // Flight that took position 2 → id 3.
    expect(fc.selectedFlightId.value).toBe(3)
  })

  it('remove() leaves selection alone when a non-selected flight is removed', () => {
    const fc = fcWithFlights(stubFlight(1), stubFlight(2), stubFlight(3))
    fc.select(2)
    fc.remove(1)
    expect(fc.selectedFlightId.value).toBe(2)
  })

  it('clear() wipes everything', () => {
    const fc = fcWithFlights(stubFlight(1), stubFlight(2))
    fc.select(1)
    fc.parseErrors.value.push({name: 'x.igc', msg: 'oops'})
    fc.clear()
    expect(fc.flights.value).toEqual([])
    expect(fc.selectedFlightId.value).toBe(null)
    expect(fc.parseErrors.value).toEqual([])
  })
})


describe('FlightCollection.sorted()', () => {
  const make = (id, {start = 0, points = 0, dur = 0, name = ''} = {}) =>
    markRaw({id, color: '#000', hidden: false,
             score: {score: points},
             track: {t: [start, start + dur], filename: name}})

  it('start: ascending by t[0]', () => {
    const fc = fcWithFlights(make(1, {start: 300}),
                             make(2, {start: 100}),
                             make(3, {start: 200}))
    expect(fc.sorted('start').map(f => f.id)).toEqual([2, 3, 1])
  })

  it('points: descending by score.score', () => {
    const fc = fcWithFlights(make(1, {points: 10}),
                             make(2, {points: 50}),
                             make(3, {points: 30}))
    expect(fc.sorted('points').map(f => f.id)).toEqual([2, 3, 1])
  })

  it('filename: locale-compare ascending', () => {
    const fc = fcWithFlights(make(1, {name: 'charlie.igc'}),
                             make(2, {name: 'alpha.igc'}),
                             make(3, {name: 'bravo.igc'}))
    expect(fc.sorted('filename').map(f => f.id)).toEqual([2, 3, 1])
  })

  it('unknown sort key keeps original order', () => {
    const fc = fcWithFlights(make(1), make(2), make(3))
    expect(fc.sorted('nope').map(f => f.id)).toEqual([1, 2, 3])
  })
})


describe('FlightCollection — thermal model API', () => {
  // Stub flights advertising specific thermal models.
  const flightWithModels = (id, names) => stubFlight(id, {
    thermalModels: names.map(name => ({name,
      coreX: new Float32Array(0), coreY: new Float32Array(0),
      coreStrength: new Float32Array(0), coreRadius: new Float32Array(0),
      coreVar: new Float32Array(0), coreResid: new Float32Array(0)})),
  })

  it('availableThermalModels() lists names in per-flight order, dedup', () => {
    const fc = fcWithFlights(
      flightWithModels(1, ['flow cosfit', 'tgrad cosfit']),
      flightWithModels(2, ['tgrad cosfit', 'whar cosfit']))
    expect(fc.availableThermalModels())
      .toEqual(['flow cosfit', 'tgrad cosfit', 'whar cosfit'])
  })

  it('availableThermalModels() is empty when no flights loaded', () => {
    const fc = new FlightCollection()
    expect(fc.availableThermalModels()).toEqual([])
  })

  it('setThermalModel() falls back to first available if requested missing', () => {
    const fc = fcWithFlights(flightWithModels(1, ['flow cosfit', 'tgrad cosfit']))
    fc.setThermalModel('does-not-exist')
    expect(fc.thermalModelName.value).toBe('flow cosfit')
  })

  it('setThermalModel() applies the selected name', () => {
    const fc = fcWithFlights(flightWithModels(1, ['flow cosfit', 'tgrad cosfit']))
    fc.setThermalModel('tgrad cosfit')
    expect(fc.thermalModelName.value).toBe('tgrad cosfit')
  })

  it('setThermalModelNum(N) selects the Nth (1-based) available, returns true', () => {
    const fc = fcWithFlights(flightWithModels(1, ['a', 'b', 'c']))
    expect(fc.setThermalModelNum(2)).toBe(true)
    expect(fc.thermalModelName.value).toBe('b')
  })

  it('setThermalModelNum(N) returns false and is no-op when N out of range', () => {
    const fc = fcWithFlights(flightWithModels(1, ['a', 'b']))
    fc.setThermalModel('a')
    expect(fc.setThermalModelNum(9)).toBe(false)
    expect(fc.thermalModelName.value).toBe('a')
  })

  it('setThermalModelNum(0) returns false (1-based interface)', () => {
    const fc = fcWithFlights(flightWithModels(1, ['a']))
    expect(fc.setThermalModelNum(0)).toBe(false)
  })
})


describe('FlightCollection._commitAdded', () => {
  it('no-op when added is empty', () => {
    const fc = new FlightCollection()
    let sideRan = false
    fc._commitAdded([], () => {sideRan = true})
    expect(fc.flights.value).toEqual([])
    expect(sideRan).toBe(false)
  })

  it('appends to flights array, preserves order', () => {
    const fc = fcWithFlights(stubFlight(1))
    fc._commitAdded([stubFlight(2), stubFlight(3)])
    expect(fc.flights.value.map(f => f.id)).toEqual([1, 2, 3])
  })

  it('auto-selects first flight only when length becomes 1', () => {
    const fc = new FlightCollection()
    fc._commitAdded([stubFlight(7)])
    expect(fc.selectedFlightId.value).toBe(7)

    fc._commitAdded([stubFlight(8), stubFlight(9)])
    expect(fc.selectedFlightId.value).toBe(7)   // unchanged
  })

  it('runs the sideEffect callback after appending', () => {
    const fc = new FlightCollection()
    let calls = 0
    fc._commitAdded([stubFlight(1)], () => {calls++})
    expect(calls).toBe(1)
  })

  it('multi-flight first commit does NOT auto-select (current contract)', () => {
    // Documents the existing "length == 1" guard: dropping 3 files at
    // once onto an empty list leaves no flight selected.
    const fc = new FlightCollection()
    fc._commitAdded([stubFlight(1), stubFlight(2), stubFlight(3)])
    expect(fc.selectedFlightId.value).toBe(null)
  })
})
