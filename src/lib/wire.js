export function snapshotReceiver() {
  let pending = null
  return (raw, lastStamp, now) => {
    let msg
    try { msg = typeof raw === 'string' ? JSON.parse(raw) : raw } catch { return null }
    if (!msg || msg.v !== 1 || msg.kind !== 'snapshot' || !Number.isSafeInteger(msg.stamp) || msg.stamp <= lastStamp ||
        !Number.isInteger(msg.n) || msg.n < 1 || msg.n > 260 || !Number.isInteger(msg.i) || msg.i < 0 || msg.i >= msg.n ||
        typeof msg.part !== 'string' || msg.part.length > 600) return null
    if (pending && msg.stamp < pending.stamp) return null
    if (!pending || pending.stamp !== msg.stamp) pending = { stamp: msg.stamp, at: now, parts: new Array(msg.n), seen: 0 }
    if (pending.parts.length !== msg.n || pending.parts[msg.i] !== undefined) return null
    pending.parts[msg.i] = msg.part
    pending.seen++
    if (pending.seen < msg.n) return null
    const { stamp, at, parts } = pending
    pending = null
    try { return { stamp, at, snapshot: JSON.parse(parts.join('')) } } catch { return null }
  }
}
