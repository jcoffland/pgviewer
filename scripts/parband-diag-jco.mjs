import {readFileSync} from 'fs'
import {trackFromParsed} from '../src/igc/parser.js'
import IGCParser from 'igc-parser'

const text = readFileSync('igc/20260426-panarotta/2026-04-26-XCT-JCO-01.igc', 'utf8')
const parsed = IGCParser.parse(text, {lenient: true})
const track = trackFromParsed(parsed, 'JCO')
console.log('Loaded track. thermals:', track.thermals?.length || 0)
