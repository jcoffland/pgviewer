// Flat decoration group. The payload is a single array of scene items
// (Entities or Primitives). Used for static decoration: shadow wall,
// task waypoint legs, route legs.

import {SceneGroup} from './sceneGroup.js'


export class Group extends SceneGroup {
  // Convenient accessor; identical to the base's _payload but typed
  // semantically.
  get items() { return this._payload }

  *_iterate(items) { yield* items }
}
