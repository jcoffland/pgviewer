// Scene-group helpers used by the per-concern layer modules. The
// FlightLayer composes its decoration layers from these two shapes:
//
//   Group         — a flat array of scene items, built once on first
//                   show and released on hide. Used for static
//                   decoration: shadow wall, task waypoint legs,
//                   route legs + markers.
//
//   IndexedGroup  — an index-aligned array of scene items, one bucket
//                   per logical item (per thermal, per glide, per
//                   dive). Supports per-bucket selection highlight and
//                   per-bucket visibility filtering — required by the
//                   "show only selected" mode.
//
// Each class is parameterised by an adapter that maps add/remove onto
// either viewer.entities or viewer.scene.primitives, so the same logic
// drives Cesium Entity-based and Primitive-based decorations.


// Adapter for entity decorations.
export const entityAdapter = {
  add:    (viewer, e) => viewer.entities.add(e),
  remove: (viewer, e) => viewer.entities.remove(e),
  // Flatten a bucket (Entity[]) into individual items for add/remove.
  itemsIn: bucket => bucket,
  // Toggle .show across a bucket.
  setShow: (bucket, v) => { for (const e of bucket) e.show = v },
}


// Adapter for primitive decorations. Each bucket is either null
// (degenerate segment) or a single Primitive — wrapped in a 1-element
// array so we can use the same iteration shape as the entity adapter.
export const primitiveAdapter = {
  add:    (viewer, p) => viewer.scene.primitives.add(p),
  remove: (viewer, p) => viewer.scene.primitives.remove(p),
  itemsIn: bucket => bucket,
  setShow: (bucket, v) => { for (const p of bucket) p.show = v },
}


// Shared helpers --------------------------------------------------------

// Iterate every individual item across an index-aligned buckets array,
// skipping null buckets and empty buckets.
const forEachItem = (buckets, adapter, fn) => {
  for (const bucket of buckets) {
    if (!bucket) continue
    for (const it of adapter.itemsIn(bucket)) fn(it)
  }
}


// ---------- Group (static, flat) ----------
//
// Lazily builds a flat array of scene items on first show. Releases on
// hide. The builder receives whatever extra args the caller passes to
// setVisible(true, ...args).
export class Group {
  constructor({build, adapter}) {
    this.build   = build
    this.adapter = adapter
    this.items   = null
    this.viewer  = null
  }

  attach(viewer) {
    this.viewer = viewer
    if (!this.items) return
    for (const it of this.items) this.adapter.add(viewer, it)
  }

  detach() {
    if (!this.viewer) return
    if (this.items)
      for (const it of this.items) this.adapter.remove(this.viewer, it)
    this.viewer = null
  }

  setVisible(v, ...buildArgs) {
    if (v) this._ensure(...buildArgs)
    else   this._release()
  }

  // Re-run the builder in place, preserving the attached state. No-op
  // when not currently built (the next setVisible(true) will pick up
  // the fresh data anyway).
  rebuild(...buildArgs) {
    if (!this.items) return
    this._release()
    this._ensure(...buildArgs)
  }

  _ensure(...buildArgs) {
    if (this.items) return
    this.items = this.build(...buildArgs) || []
    if (this.viewer)
      for (const it of this.items) this.adapter.add(this.viewer, it)
  }

  _release() {
    if (!this.items) return
    if (this.viewer)
      for (const it of this.items) this.adapter.remove(this.viewer, it)
    this.items = null
  }
}


// ---------- IndexedGroup (selection + filter) ----------
//
// Each bucket corresponds to one logical item (one thermal, one glide,
// one dive, one thermal cylinder, ...). The builder must return an
// index-aligned array — for entity layers, one Entity[] per item; for
// primitive layers, one [Primitive] (or null) per item.
//
//   paint(buckets, selectedIdx) — optional. Mutates colours/styles to
//                                 reflect the active selection. Called
//                                 on _ensure() and on setSelected().
//   kindName                    — identifies this layer in metric filters
//                                 ('thermal' | 'glide' | 'dive' | ...).
export class IndexedGroup {
  constructor({build, adapter, paint, kindName}) {
    this.build    = build
    this.adapter  = adapter
    this.paint    = paint || null
    this.kindName = kindName
    this.buckets  = null
    this.viewer   = null
    this.selected = -1
  }

  attach(viewer) {
    this.viewer = viewer
    if (!this.buckets) return
    forEachItem(this.buckets, this.adapter, it => this.adapter.add(viewer, it))
  }

  detach() {
    if (!this.viewer) return
    if (this.buckets)
      forEachItem(this.buckets, this.adapter,
                  it => this.adapter.remove(this.viewer, it))
    this.viewer = null
  }

  setVisible(v, ...buildArgs) {
    if (v) this._ensure(...buildArgs)
    else   this._release()
  }

  // Re-run the builder in place, preserving the attached state.
  rebuild(...buildArgs) {
    if (!this.buckets) return
    this._release()
    this._ensure(...buildArgs)
  }

  setSelected(idx) {
    if (idx == this.selected) return
    this.selected = idx
    if (this.buckets && this.paint) this.paint(this.buckets, this.selected)
  }

  // filter == null → all visible; otherwise show only buckets whose
  // (kindName == filter.kind && index == filter.idx).
  applyFilter(filter) {
    if (!this.buckets) return
    const showAll = filter == null
    for (let s = 0; s < this.buckets.length; s++) {
      const bucket = this.buckets[s]
      if (!bucket) continue
      const visible = showAll || (filter.kind == this.kindName && s == filter.idx)
      this.adapter.setShow(bucket, visible)
    }
  }

  _ensure(...buildArgs) {
    if (this.buckets) return
    this.buckets = this.build(...buildArgs) || []
    if (this.paint) this.paint(this.buckets, this.selected)
    if (this.viewer)
      forEachItem(this.buckets, this.adapter,
                  it => this.adapter.add(this.viewer, it))
  }

  _release() {
    if (!this.buckets) return
    if (this.viewer)
      forEachItem(this.buckets, this.adapter,
                  it => this.adapter.remove(this.viewer, it))
    this.buckets = null
  }
}
