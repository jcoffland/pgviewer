// SHA-256 hex hash of a string. Uses the browser's SubtleCrypto, which
// is hardware-accelerated and sub-millisecond for typical IGC files
// (100–500 KB). Used to dedup files by content rather than filename so
// two different files with the same name can both be loaded.
export const sha256Hex = async text => {
  const buf = new TextEncoder().encode(text)
  const digest = await crypto.subtle.digest('SHA-256', buf)
  const bytes = new Uint8Array(digest)
  let s = ''
  for (let i = 0; i < bytes.length; i++)
    s += bytes[i].toString(16).padStart(2, '0')
  return s
}
