export function emptyState() {
  return {
    device: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`,
    seq: 0, outbox: [], active: null, stamp: 0, off: null,
    cursor: null, rest: null, restAt: 0, haptics: true, keepAwake: false,
  }
}

const sideUp = row => row.sides && (!row.sides.L.done ? 'L' : !row.sides.R.done ? 'R' : null)
const firstOpen = entry => entry.sets.findIndex(row => !row.done)

// An older phone snapshot cannot undo a set whose event is still in the outbox.
function workingEntries(state) {
  const pendingBySet = new Map()
  for (const event of state.outbox) {
    if (event.type !== 'setDone' || event.wid !== state.active.id) continue
    const pending = pendingBySet.get(event.sid) || []
    pending.push(event)
    pendingBySet.set(event.sid, pending)
  }
  return state.active.entries.map(entry => ({ ...entry, sets: entry.sets.map(row => {
    const pending = pendingBySet.get(row.sid)
    if (!pending) return row
    if (!row.sides) return { ...row, done: true }
    const sides = { ...row.sides }
    for (const event of pending) if (event.side) sides[event.side] = { ...sides[event.side], done: true }
    return { ...row, sides, done: sides.L.done && sides.R.done }
  }) }))
}

export function currentSet(state) {
  if (!state.active) return null
  const entries = workingEntries(state)
  const start = state.cursor == null ? state.active.cur || 0 : state.cursor
  let ei = start
  if (!entries[ei] || firstOpen(entries[ei]) < 0) {
    ei = entries.findIndex((entry, i) => i > start && firstOpen(entry) >= 0)
    if (ei < 0) ei = entries.findIndex(entry => firstOpen(entry) >= 0)
  }
  if (ei < 0) return null
  const entry = entries[ei]
  const si = firstOpen(entry)
  const row = entry.sets[si]
  const side = sideUp(row) || null
  const values = side ? row.sides[side] : row
  const supported = !!row.sid && (entry.mode === 'time' ? row.sec > 0 : entry.mode === 'reps' && values.r > 0)
  return { entries, entry, row, values, side, ei, si, supported }
}

function append(state, type, now, fields) {
  const seq = state.seq + 1
  const event = { id: `vela-${state.device}-${seq}`, type, seq, wid: state.active.id, at: now, off: state.off || 0, ...fields }
  return { ...state, seq, outbox: state.outbox.concat(event) }
}

export function restLeft(state, now) {
  const rest = state.rest
  return rest ? rest.paused ? rest.left : Math.max(0, Math.ceil((rest.endsAt - now) / 1000)) : 0
}

export function completeSet(state, expected, now) {
  if (!state.active || state.active.pausedAt || restLeft(state, now)) return state
  const target = currentSet(state)
  if (!target || !target.supported || expected !== setKey(state, target)) return state
  const { entries, entry, row, values, side, ei, si } = target
  const otherSide = side && !row.sides[side === 'L' ? 'R' : 'L'].done
  let start = ei, end = ei
  if (entry.group) {
    while (start > 0 && entries[start - 1].group === entry.group) start--
    while (end + 1 < entries.length && entries[end + 1].group === entry.group) end++
  }
  const unit = entries.slice(start, end + 1).map((_entry, index) => start + index)
  const hasWork = index => entries[index].sets.some((set, i) => !set.done && (index !== ei || i !== si || otherSide))
  const nextInUnit = unit.find(index => index > ei && hasWork(index))
  const anyInUnit = unit.find(hasWork)
  const into = entries.findIndex((_entry, index) => index > end && hasWork(index))
  const nextOutside = into >= 0 ? into : entries.findIndex((_entry, index) => hasWork(index))
  const cursor = otherSide ? ei : (nextInUnit ?? anyInUnit ?? (nextOutside >= 0 ? nextOutside : ei))
  let seconds = 0
  if (otherSide) seconds = row.sideRestSec || 0
  else if (nextInUnit == null && anyInUnit != null) seconds = row.restSec || 0
  else if (anyInUnit == null && nextOutside >= 0) seconds = row.transitionSec ?? row.restSec ?? 0
  const endsAt = seconds > 0 ? now + seconds * 1000 : 0
  const next = append(state, 'setDone', now, {
    exId: entry.id, entryIdx: ei, setIdx: si, sid: row.sid, restEnd: endsAt,
    ...(values.w != null ? { w: values.w } : {}), ...(values.r != null ? { r: values.r } : {}),
    ...(entry.mode === 'time' ? { sec: row.sec } : {}), ...(side ? { side } : {}),
  })
  return { ...next, cursor, restAt: now - (state.off || 0), rest: endsAt ? { endsAt } : null }
}

export function setKey(state, target = currentSet(state)) {
  return target ? `${state.active.id}/${target.row.sid}/${target.side || ''}` : ''
}

export function changeRest(state, seconds, now) {
  if (!state.active || !state.rest || state.rest.paused || restLeft(state, now) === 0) return state
  const endsAt = seconds ? state.rest.endsAt + seconds * 1000 : null
  const next = append(state, 'rest', now, { endsAt })
  return { ...next, restAt: now - (state.off || 0), rest: endsAt ? { endsAt } : null }
}

export function applySnapshot(state, snapshot, stamp, receivedAt) {
  if (!snapshot || snapshot.v !== 1 || stamp <= state.stamp) return state
  const active = snapshot.active
  if (active && (!active.id || !Array.isArray(active.entries) || active.entries.some(entry => !Array.isArray(entry.sets)))) return state
  const sample = receivedAt - snapshot.now
  const off = Number.isFinite(sample) && Math.abs(sample) < 12 * 3600e3
    ? (state.off == null || Math.abs(sample - state.off) > 60e3 ? sample : Math.min(state.off, sample))
    : state.off
  const acked = snapshot.acked || []
  const outbox = state.outbox.filter(event => !acked.includes(event.id))
  const same = !!active && active.id === state.active?.id
  const restAt = active?.restAt || 0
  let rest = same ? state.rest : null
  if (!same || restAt > state.restAt) {
    if (active?.restPaused) rest = { paused: true, left: active.restLeft || 0 }
    else if (active?.rest?.endsAt) {
      const endsAt = active.rest.endsAt + (off || 0)
      const notified = rest?.notified && Math.abs(rest.endsAt - endsAt) < 1000
      rest = { endsAt, notified }
    } else rest = null
  }
  const cursor = same && active.cur === state.active.cur ? state.cursor : null
  return {
    ...state, stamp, active, off, cursor, outbox, rest,
    restAt: same ? Math.max(state.restAt, restAt) : restAt,
    haptics: snapshot.settings?.restHaptics !== false,
  }
}
