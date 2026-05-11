// English translations.
//
// Convention: short UI strings (a couple of words) use their English
// text as the key directly so they don't need an entry here — the
// fallback in t() returns the key itself. Longer strings (full
// sentences, descriptions, paragraphs) use short dotted keys
// (`tip.X`, `coloring.X.help`, `metric.X.desc`, …) and MUST have an
// entry here.
//
// Every language file (de/it/fi) carries the same key set.

export default {
  // Tooltips (`tip.*`) — hover descriptions on UI elements.
  'tip.lang':              'Language',
  'tip.fixTime':           'Fix timestamp (UTC)',
  'tip.altMSL':            'Altitude above mean sea level',
  'tip.altAGL':            'Altitude above ground (MSL minus terrain elevation)',
  'tip.ground':            'Terrain elevation under the pilot',
  'tip.climb':             'GPS-derived vertical speed (m/s)',
  'tip.speed':             'Ground speed in km/h',
  'tip.airSpeed':          'Estimated airspeed (ground speed minus wind, km/h)',
  'tip.wind':              'Estimated wind: speed and meteorological direction (where the wind is coming from)',
  'tip.taskName':          'Declared task name',
  'tip.totalDist':         'Sum of all leg distances',
  'tip.tpName':            'Turnpoint name',
  'tip.lat':               'Latitude in decimal degrees',
  'tip.lon':               'Longitude in decimal degrees',
  'tip.declAlt':           'Declared altitude (m)',
  'tip.radius':            'Cylinder/observation radius',
  'tip.startWp':           'Starting waypoint',
  'tip.endWp':             'Ending waypoint',
  'tip.gcDist':            'Great-circle distance',
  'tip.bearing':           'Initial bearing',
  'tip.scoringType':       'Scoring type',
  'tip.scoredDist':        'Scored distance',
  'tip.scoredPoints':      'Scored points',
  'tip.distBonus':         'Distance bonus multiplier',
  'tip.straightDist':      'Straight-line distance',
  'tip.altAtFix':          'Altitude at the matching track fix',
  'tip.altLegStart':       'Altitude at leg start',
  'tip.altLegEnd':         'Altitude at leg end',
  'tip.distToNext':        'Distance from this point to the next',
  'tip.altThStart':        'Altitude at thermal entry',
  'tip.altThEnd':          'Altitude at thermal exit',
  'tip.altGain':           'Altitude gained in this thermal',
  'tip.thermalTime':       'Time spent in this thermal (mm:ss)',
  'tip.thermalAvg':        'Total altitude gain divided by duration',
  'tip.peakStrength':      'Highest core strength reached',
  'tip.avgStrength':       'Average core strength',
  'tip.series.netto':      "Air's vertical velocity at the pilot's location: smoothed climb plus a constant sink approximation (m/s)",
  'tip.series.w':          'Core strength (m/s)',
  'tip.series.r':          'Thermal radius (Gaussian sigma, m)',
  'tip.series.coreDist':   'Distance from pilot to estimated core position (m)',
  'tip.series.wind':       "Estimated wind speed at the pilot's altitude (m/s)",
  'tip.series.speed':      'Ground speed (km/h)',
  'tip.series.climb':      'Raw GPS-derived vertical speed (m/s)',
  'tip.avgRadius':         'Average estimated thermal radius',
  'tip.avgCoreDist':       'Average distance from pilot to estimated core',
  'tip.altGlideStart':     'Altitude at glide start',
  'tip.altGlideEnd':       'Altitude at glide end',
  'tip.netAlt':            'Net altitude change',
  'tip.altLost':           'Altitude lost',
  'tip.glideRatio':        'Glide ratio: distance / altitude lost',
  'tip.glideTime':         'Time spent in this glide (mm:ss)',
  'tip.avgSpeed':          'Average ground speed',
  'tip.avgVert':           'Average vertical speed (negative = down)',
  'tip.altDiveStart':      'Altitude at dive start',
  'tip.altDiveEnd':        'Altitude at dive end',
  'tip.diveTime':          'Time spent in this dive (mm:ss)',
  'tip.nThermals':         'Number of detected thermals',
  'tip.nGlides':           'Number of glide segments',
  'tip.nDives':            'Number of dive segments',
  'tip.totalGain':         'Total altitude gained across all thermals',
  'tip.totalGlideDist':    'Total glide distance',
  'tip.totalDrop':         'Sum of altitude lost across all dives',
  'tip.bestClimb':         'Highest average climb rate across any single thermal',
  'tip.bestGlide':         'Best glide ratio achieved on any single glide',
  'tip.bestDive':          'Worst sink rate over any single dive',

  // Settings dialog tooltips.
  'tip.flightSort':        'Order in which loaded tracks appear in the side list',
  'tip.coloringScope':     'Apply the coloring to only the selected track, or to every visible track',
  'tip.coloringPrimary':   'Variable used to color the track polyline in the 3D view',
  'tip.mapProvider':       'Imagery provider for the 3D map background',
  'tip.thermalModel':      "Algorithm used to estimate each thermal's core position, radius, and strength",
  'tip.shadow':            'Render a translucent vertical wall under the selected flight from each fix down to the terrain (toggle with S)',
  'tip.onlySelected':      'Solo the selected flight: hide every other track, and within this track hide every metric item except the active one (toggle with O)',
  'tip.onlyCores':         'Hide thermal cylinder bodies; show only the colored core lines (toggle with C)',
  'tip.pilotDot':          'Show the per-pilot dot at the hover-time position (toggle with D)',
  'tip.thermalTraces':     "Render Lagrangian parcel projections from each lifting fix in a thermal: a short line through the fix extrapolated by the local wind and the fix's lift, fading with confidence over ±60 s (toggle with T)",
  'tip.trackTrail':        'Render only the part of each track within ±window seconds of the hover time, fading at the ends. 0 = off.',
  'tip.thermalModelKey':   'Press {n} for {name}',

  // Coloring dropdown help text.
  'coloring.climb.help':    'Color by climb rate: red is strong climb, blue is sink.',
  'coloring.altitude.help': 'Color by altitude above sea level.',
  'coloring.tec.help':      'Color by total energy compensated climb (climb + speed change).',
  'coloring.speed.help':    'Color by ground speed.',
  'coloring.time.help':     'Color by time, from start of track to end.',
  'coloring.solid.help':    'Single color for the whole track.',
  'coloring.hidden.help':   'Hide the track polyline (other layers like marks and analysis stay visible).',

  // Metric panel item descriptions.
  'metric.thermalDesc':    'a sustained climb segment',
  'metric.glideDesc':      'a forward glide between thermals',
  'metric.diveDesc':       'a steep descent / strong sink segment',

  // Dropzone and empty states.
  'dropzone.prompt':       'Drop or click to add IGC',
  'dropzone.fullPrompt':   'Drop IGC files or click to choose',
  'noFlights.message':     'Drop one or more IGC files to begin.',

  // Share dialog.
  'share.tooLarge':        'shared bundle too large',
  'share.expired':         'the shared file is no longer available (it may have expired)',

  // Guide modal — shown on first load when nothing is loaded yet.
  'guide.tagline':         '3D visualization and analysis of paragliding flights.',
  'guide.feat.load':       'Drop IGC files here or click to choose.',
  'guide.feat.compare':    'Compare multiple flights side-by-side on a 3D globe with terrain.',
  'guide.feat.altChart':   'Hover the altitude chart to sync pilot positions everywhere.',
  'guide.feat.analysis':   'Inspect thermals, glides, and dives in the Analysis tab.',
  'guide.feat.thermals':   'Switch thermal-core models with the 1–9 keys.',
  'guide.feat.share':      'Share loaded flights via a single URL.',
  'guide.openAbout':       'Open About later for the full keyboard shortcut list and details.',
  'guide.author':          'Joseph Coffland',

  // About dialog body. Plain HTML; rendered with v-html.
  about: `
    <h4>What it is</h4>
    <p>A 3D viewer for paragliding IGC tracks. Satellite globe with terrain
       plus a hover-synced altitude chart, per-flight analysis, and
       side-by-side multi-flight comparison.</p>

    <h4>Bottom panel</h4>
    <p><b>Altitude</b> shows the chart for every loaded flight.
       <b>Analysis</b> lists detected thermals, glides, and dives with
       per-segment stats — selecting an item flies the camera to it.
       <b>Route</b> shows the scored XC route; <b>Task</b> shows the
       declared task when the IGC carries one.</p>

    <h4>Thermal models</h4>
    <p>Three core models (<i>flow</i>, <i>tgrad</i>, <i>whar</i>) estimate
       every thermal's position, radius, and strength. Press <b>1</b>–<b>9</b>
       to switch active model. Cores render as colored cylinders; <b>C</b>
       hides the cylinder bodies and shows only the core lines.</p>

    <h4>Controls</h4>
    <p>Drag IGC files into the side panel to load. Left-drag pans,
       scroll/right-drag zooms, middle-drag (or Ctrl + left-drag) rotates.
       The crosshair frames all tracks; double-click the chart to frame
       the current hover position.</p>

    <h4>Hotkeys</h4>
    <p><b>S</b> shadow · <b>O</b> solo selected · <b>C</b> only cores ·
       <b>D</b> pilot dot · <b>T</b> thermal traces ·
       <b>1</b>–<b>9</b> thermal model ·
       <b>↑↓</b> step rows · <b>←→</b> orbit camera</p>

    <h4>Sharing</h4>
    <p><i>Create shareable link</i> bundles the loaded tracks into a URL
       anyone can open.</p>
  `,
}
