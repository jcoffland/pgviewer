// Small formatters shared between TrackList and TrackDetail. Pure
// functions on a flight or unix timestamp — no Vue / Cesium.


// Pilot · Glider, or filename if those weren't recorded.
export const legendFor = f => {
  const t     = f.track
  const parts = []
  if (t.pilotName)  parts.push(t.pilotName)
  if (t.gliderType) parts.push(t.gliderType)
  return parts.length ? parts.join(' · ') : t.filename
}


// Legend + the flight's date, used as a hover-title on rows / detail head.
export const legendTitle = f => {
  const ts = f.track.t
  if (!ts.length) return legendFor(f)
  return `${legendFor(f)} - ${dateStr(ts[0])}`
}


// IGC times are UTC. Display HH:MM in UTC to match the source.
export const timeStr = unix => {
  const d  = new Date(unix * 1000)
  const hh = String(d.getUTCHours()).padStart(2, '0')
  const mm = String(d.getUTCMinutes()).padStart(2, '0')
  return `${hh}:${mm}`
}


export const dateStr = unix => {
  const d  = new Date(unix * 1000)
  const y  = d.getUTCFullYear()
  const m  = String(d.getUTCMonth() + 1).padStart(2, '0')
  const dd = String(d.getUTCDate()).padStart(2, '0')
  return `${y}-${m}-${dd}`
}
