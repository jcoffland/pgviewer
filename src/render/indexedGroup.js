// Indexed decoration group. The payload is an index-aligned array of
// buckets — one bucket per logical item (per thermal, per glide, per
// dive) — supporting per-bucket selection highlight and per-bucket
// visibility filtering for the "show only selected" mode.
//
// A bucket is either null (degenerate item) or an array of scene
// items belonging to that index.

import {SceneGroup} from './sceneGroup.js'


export class IndexedGroup extends SceneGroup {
  kindName = ''        // subclass: 'thermal' | 'glide' | 'dive' | ...
  selected = -1

  get buckets() { return this._payload }

  // Subclass-overridable: mutate per-bucket colours/styles to reflect
  // the active selection. Default is a no-op (used by layers that
  // don't re-paint on selection, e.g. thermal cylinders).
  paint(_buckets, _selectedIdx) {}

  *_iterate(buckets) {
    for (const bucket of buckets) {
      if (!bucket) continue
      yield* bucket
    }
  }

  _afterBuild(buckets) { this.paint(buckets, this.selected) }

  setSelected(idx) {
    if (idx == this.selected) return
    this.selected = idx
    if (this._payload) this.paint(this._payload, this.selected)
  }

  // filter == null → all visible; otherwise show only the bucket
  // whose (kindName == filter.kind && index == filter.idx).
  applyFilter(filter) {
    if (!this._payload) return
    const showAll = filter == null
    for (let s = 0; s < this._payload.length; s++) {
      const bucket = this._payload[s]
      if (!bucket) continue
      const visible = showAll || (filter.kind == this.kindName && s == filter.idx)
      for (const it of bucket) it.show = visible
    }
  }
}
