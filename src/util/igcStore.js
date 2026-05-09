// IndexedDB-backed store for loaded IGC files. Each entry is
// {name, text}; name is the primary key. Used so a page reload (no
// share-hash present) auto-restores whatever IGCs the user had open.
//
// IndexedDB instead of localStorage so the per-origin quota is many
// hundreds of MB rather than ~5 MB — IGC files run 100–500 KB each
// and a working set of dozens of flights is normal.

const DB_NAME    = 'pg-viewer'
const STORE      = 'igcs'
const DB_VERSION = 1


const openDb = () => new Promise((resolve, reject) => {
  if (typeof indexedDB == 'undefined')
    return reject(new Error('IndexedDB unavailable'))
  const req = indexedDB.open(DB_NAME, DB_VERSION)
  req.onupgradeneeded = () => {
    const db = req.result
    if (!db.objectStoreNames.contains(STORE))
      db.createObjectStore(STORE, {keyPath: 'name'})
  }
  req.onsuccess = () => resolve(req.result)
  req.onerror   = () => reject(req.error)
})


// Run `fn(store)` inside a transaction, resolving on tx.oncomplete.
// fn may issue multiple put/delete/clear ops; do not return a Promise
// from it (transactions auto-commit when the JS task ends).
const tx = async (mode, fn) => {
  const db = await openDb()
  try {
    const t = db.transaction(STORE, mode)
    fn(t.objectStore(STORE))
    await new Promise((res, rej) => {
      t.oncomplete = () => res()
      t.onerror    = () => rej(t.error)
      t.onabort    = () => rej(t.error || new Error('aborted'))
    })
  } finally {
    db.close()
  }
}


// Run a read transaction whose body issues a single get-style request
// and returns its result.
const txRead = async fn => {
  const db = await openDb()
  try {
    const t = db.transaction(STORE, 'readonly')
    const req = fn(t.objectStore(STORE))
    return await new Promise((res, rej) => {
      req.onsuccess = () => res(req.result)
      req.onerror   = () => rej(req.error)
    })
  } finally {
    db.close()
  }
}


export const add    = items => tx('readwrite', s => {
  for (const it of items) s.put(it)
})

export const remove = name  => tx('readwrite', s => {s.delete(name)})

export const clear  = ()    => tx('readwrite', s => {s.clear()})

export const all    = ()    => txRead(s => s.getAll()).then(r => r || [])
