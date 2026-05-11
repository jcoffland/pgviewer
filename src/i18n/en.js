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

  // About dialog body. Plain HTML; rendered with v-html.
  about: `
    <h4>What it is</h4>
    <p>A 3D viewer for paragliding flight tracks (IGC files). Tracks render
       on a satellite globe with terrain.</p>

    <h4>Loading tracks</h4>
    <p>Drag and drop one or more IGC files into the side panel, or click
       to choose.</p>

    <h4>Coloring tracks</h4>
    <p>Use the dropdown under each loaded track to color by climb rate,
       altitude, energy, ground speed, time, or solid color. Hidden
       removes the polyline while keeping marks and analysis visible.</p>

    <h4>Settings and view</h4>
    <p>The gear icon toggles layers (shadow, altitude/time marks,
       waypoints) and analysis overlays (thermals, glides, dives). The
       crosshair button frames all loaded tracks; double-click the
       altitude chart to frame the current hover positions.</p>

    <h4>Mouse controls</h4>
    <p>Left-drag pans the view. Right-drag or scroll wheel zooms.
       Middle-drag (or Ctrl + left-drag) tilts and rotates the camera.</p>

    <h4>Hover and altitude chart</h4>
    <p>Hover the altitude chart to see each pilot's position on the globe.
       The hover persists when the cursor leaves the chart.</p>

    <h4>Sharing</h4>
    <p>Create shareable link uploads the loaded tracks to deduplicated
       storage and produces a URL that opens the same set of tracks for
       anyone with the link.</p>
  `,
}
