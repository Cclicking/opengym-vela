const FRAGMENT_IDLE_MS = 30_000

export function snapshotReceiver() {
  let pending = null
  let timeout = null

  function clear() {
    if (timeout !== null) clearTimeout(timeout)
    timeout = null
    pending = null
  }

  function expire() {
    if (!pending) return
    const remaining = FRAGMENT_IDLE_MS - (Date.now() - pending.lastAt)
    if (remaining > 0) timeout = setTimeout(expire, Math.min(FRAGMENT_IDLE_MS, remaining))
    else clear()
  }

  function receive(raw, lastStamp, now) {
    let msg
    try { msg = typeof raw === 'string' ? JSON.parse(raw) : raw } catch { return null }
    if (!msg || msg.v !== 1 || msg.kind !== 'snapshot' || !Number.isSafeInteger(msg.stamp) || msg.stamp <= lastStamp ||
        !Number.isInteger(msg.n) || msg.n < 1 || msg.n > 260 || !Number.isInteger(msg.i) || msg.i < 0 || msg.i >= msg.n ||
        typeof msg.part !== 'string' || msg.part.length > 600) return null
    if (pending && now - pending.lastAt >= FRAGMENT_IDLE_MS) clear()
    if (pending && msg.stamp < pending.stamp) return null
    if (!pending || pending.stamp !== msg.stamp) {
      pending = { stamp: msg.stamp, at: now, lastAt: now, parts: new Array(msg.n), seen: 0 }
    }
    if (pending.parts.length !== msg.n || pending.parts[msg.i] !== undefined) return null
    pending.parts[msg.i] = msg.part
    pending.lastAt = now
    pending.seen++
    if (pending.seen < msg.n) {
      if (timeout === null) timeout = setTimeout(expire, FRAGMENT_IDLE_MS)
      return null
    }
    const { stamp, at, parts } = pending
    clear()
    try { return { stamp, at, snapshot: JSON.parse(parts.join('')) } } catch { return null }
  }

  return { receive, clear }
}
