// Coloring options for the primary track. needsEle is set for modes that
// require pressure altitude data; UI hides those when the track lacks it.
// `label` and `help` are i18n keys; resolved via $t() at render time.
export const COLORINGS = [
  {key: 'climb',       label: 'Climb',       help: 'coloring.climb.help',    needsEle: true},
  {key: 'altitude',    label: 'Altitude',    help: 'coloring.altitude.help', needsEle: true},
  {key: 'tec',         label: 'Energy',      help: 'coloring.tec.help',      needsEle: true},
  {key: 'speed',       label: 'Ground speed',help: 'coloring.speed.help'},
  {key: 'time',        label: 'Time',        help: 'coloring.time.help'},
  {key: 'solid_color', label: 'Solid color', help: 'coloring.solid.help'},
]
