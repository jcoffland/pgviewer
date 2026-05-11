// LocalStorage helpers. All swallow exceptions so a private-mode
// browser or a quota-exceeded condition silently falls back to the
// default value rather than breaking the page.


export const loadStr = (key, fallback) => {
  try {
    const v = localStorage.getItem(key)
    if (v != null) return v
  } catch {}
  return fallback
}


export const saveStr = (key, v) => {
  try { localStorage.setItem(key, v) } catch {}
}


export const loadNum = (key, fallback) => {
  try {
    const v = localStorage.getItem(key)
    if (v != null) {
      const n = parseFloat(v)
      if (!Number.isNaN(n)) return n
    }
  } catch {}
  return fallback
}


export const saveNum = (key, v) => {
  try { localStorage.setItem(key, String(v)) } catch {}
}


export const loadBool = (key, fallback) => {
  try {
    const v = localStorage.getItem(key)
    if (v != null) return v == '1'
  } catch {}
  return fallback
}


export const saveBool = (key, v) => {
  try { localStorage.setItem(key, v ? '1' : '0') } catch {}
}


// Like loadStr, but validates the stored value against an allow-list
// (e.g. map provider id). Returns `fallback` when missing or not in the
// allowed set.
export const loadFromList = (key, fallback, allowed) => {
  try {
    const v = localStorage.getItem(key)
    if (v && allowed.indexOf(v) != -1) return v
  } catch {}
  return fallback
}
