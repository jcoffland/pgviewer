// SVG marker icons for the Route layer. Encoded as data: URIs for use as
// Cesium billboard images. Mirrors the pattern of typeIcons.js.

const enc = svg =>
  'data:image/svg+xml;charset=utf-8,' +
  encodeURIComponent(svg).replace(/'/g, '%27').replace(/"/g, '%22')


// 16x16. Lucide-iteration-ccw style: arc on upper-left curving down,
// horizontal tail, rightward arrowhead. Black halo + white stroke for
// contrast on any background.
export const TURNPOINT_ICON = enc(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" width="16" height="16">' +
  '<path d="M 13 7 A 5 5 0 1 0 8 12 L 13 12" fill="none" stroke="#000" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/>' +
  '<polyline points="10.5,9.5 13,12 10.5,14.5" fill="none" stroke="#000" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/>' +
  '<path d="M 13 7 A 5 5 0 1 0 8 12 L 13 12" fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>' +
  '<polyline points="10.5,9.5 13,12 10.5,14.5" fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>' +
  '</svg>')


// 22x22. Green disc with centered equilateral triangle pointing right.
export const START_ICON = enc(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 22 22" width="22" height="22">' +
  '<circle cx="11" cy="11" r="10" fill="#1a8a3a"/>' +
  '<path d="M7.83 5.5 L17.35 11 L7.83 16.5 Z" fill="#fff"/>' +
  '</svg>')


// 22x22. Red disc with white X (rounded ends).
export const END_ICON = enc(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 22 22" width="22" height="22">' +
  '<circle cx="11" cy="11" r="10" fill="#c4302b"/>' +
  '<path d="M7 7 L15 15 M15 7 L7 15" stroke="#fff" stroke-width="2.2" stroke-linecap="round"/>' +
  '</svg>')


// 16x16. Circle with a center dot. Used for declared task waypoints.
// Black halo + white ring + white center dot for contrast on any
// background.
export const WAYPOINT_ICON = enc(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" width="16" height="16">' +
  '<circle cx="8" cy="8" r="6" fill="none" stroke="#000" stroke-width="3.2"/>' +
  '<circle cx="8" cy="8" r="6" fill="none" stroke="#fff" stroke-width="1.6"/>' +
  '<circle cx="8" cy="8" r="1.8" fill="#fff" stroke="#000" stroke-width="0.8"/>' +
  '</svg>')
