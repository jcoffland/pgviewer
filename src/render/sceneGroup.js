// Abstract base for FlightLayer's decoration layers. Encapsulates the
// lazy build → attach → release → rebuild lifecycle. Concrete subclasses
// (Group, IndexedGroup) differ only in storage shape and iteration
// strategy; everything below operates on opaque `_payload` data via the
// `_iterate(payload)` hook.

// ---- adapters: tell the base how to add/remove items to/from the viewer ----

export const entityAdapter = {
  add:    (viewer, e) => viewer.entities.add(e),
  remove: (viewer, e) => viewer.entities.remove(e),
}

export const primitiveAdapter = {
  add:    (viewer, p) => viewer.scene.primitives.add(p),
  remove: (viewer, p) => viewer.scene.primitives.remove(p),
}


export class SceneGroup {
  adapter  = null        // subclass sets entityAdapter / primitiveAdapter
  viewer   = null
  _payload = null        // null = not built; opaque shape (subclass interprets)

  // Subclass: produce the payload (whatever shape _iterate consumes).
  // Empty array / null are both treated as "no items".
  build(_flight, _scales) {
    throw new Error(`${this.constructor.name}.build() not implemented`)
  }

  // Subclass: yield every individual scene item in `payload` so the
  // base can hand each to the adapter for add/remove.
  *_iterate(_payload) {
    throw new Error(`${this.constructor.name}._iterate() not implemented`)
  }

  // Subclass hook called after a successful build, before items are
  // added to the viewer. Default no-op; IndexedGroup uses it to paint
  // the initial selection state.
  _afterBuild(_payload) {}


  // ---- public API ----

  attach(viewer) {
    this.viewer = viewer
    if (this._payload)
      for (const it of this._iterate(this._payload))
        this.adapter.add(viewer, it)
  }

  detach() {
    if (!this.viewer) return
    if (this._payload)
      for (const it of this._iterate(this._payload))
        this.adapter.remove(this.viewer, it)
    this.viewer = null
  }

  setVisible(v, ...buildArgs) {
    if (v) this._ensure(...buildArgs)
    else   this._release()
  }

  // Re-run the builder in place. No-op when not currently built — the
  // next setVisible(true) will pick up fresh data anyway.
  rebuild(...buildArgs) {
    if (!this._payload) return
    this._release()
    this._ensure(...buildArgs)
  }


  // ---- internals ----

  _ensure(...buildArgs) {
    if (this._payload) return
    this._payload = this.build(...buildArgs) || this._empty()
    this._afterBuild(this._payload)
    if (this.viewer)
      for (const it of this._iterate(this._payload))
        this.adapter.add(this.viewer, it)
  }

  _release() {
    if (!this._payload) return
    if (this.viewer)
      for (const it of this._iterate(this._payload))
        this.adapter.remove(this.viewer, it)
    this._payload = null
  }

  // Subclass-overridable: shape returned when build() yields nothing.
  _empty() { return [] }
}
