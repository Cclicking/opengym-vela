export function emptyState() {
  return {
    device: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`,
    seq: 0, outbox: [], active: null, stamp: 0, off: null,
    cursor: null, draft: null, rest: null, restAt: 0, haptics: true, keepAwake: false,
    autoRecognize: true, autoRecognizeAt: 0,
  }
}

const sideUp = row => row.sides && (!row.sides.L.done ? 'L' : !row.sides.R.done ? 'R' : null)
const firstOpen = entry => entry.sets.findIndex(row => !row.done)

// Rest and its revision are stored on state. Keep only the workout data the
// band uses between snapshots, including when reopening offline.
function compactActive(active) {
  if (!active) return null
  const { id, unit, cur, pausedAt } = active
  return {
    id, unit, cur,
    ...(pausedAt ? { pausedAt } : {}),
    entries: active.entries.map(({ id, name, mode, group, unit, sets }) => {
      const entry = { id, name, mode, sets: sets.map(compactSet) }
      if (group) entry.group = group
      if (unit) entry.unit = unit
      return entry
    }),
  }
}

function compactSet({ sid, w, r, sec, done, warmup, sides, band, restSec, transitionSec, sideRestSec }) {
  const row = { sid }
  if (w != null) row.w = w
  if (r != null) row.r = r
  if (sec) row.sec = sec
  if (done) row.done = true
  if (warmup) row.warmup = true
  if (sides) row.sides = { L: compactSide(sides.L), R: compactSide(sides.R) }
  if (band) row.band = band
  if (restSec) row.restSec = restSec
  if (transitionSec != null && transitionSec !== restSec) row.transitionSec = transitionSec
  if (sideRestSec) row.sideRestSec = sideRestSec
  return row
}

function compactSide({ w, r, done }) {
  const side = {}
  if (w != null) side.w = w
  if (r != null) side.r = r
  if (done) side.done = true
  return side
}

export function restoreState(state, saved) {
  if (!saved?.device || !Array.isArray(saved.outbox)) return state
  return {
    ...state, ...saved, active: validActive(saved.active) ? compactActive(saved.active) : null,
    autoRecognizeAt: saved.autoRecognizeAt ?? (saved.autoRecognize === false ? 1 : 0),
  }
}

// An older phone snapshot cannot undo a set whose event is still in the outbox.
function workingEntries(state) {
  const { id, entries } = state.active
  if (!state.outbox.length) return entries

  const pendingBySet = new Map()
  for (const event of state.outbox) {
    if (event.type !== 'setDone' || event.wid !== id) continue
    const side = event.side === 'L' ? 1 : event.side === 'R' ? 2 : 0
    pendingBySet.set(event.sid, (pendingBySet.get(event.sid) || 0) | side)
  }
  if (!pendingBySet.size) return entries

  let working = entries
  for (let ei = 0; ei < entries.length; ei++) {
    const entry = entries[ei]
    let sets = entry.sets
    for (let si = 0; si < entry.sets.length; si++) {
      const row = entry.sets[si]
      const pending = pendingBySet.get(row.sid)
      if (row.done || pending === undefined) continue
      let completed = row
      if (!row.sides) completed = { ...row, done: true }
      else {
        const { L, R } = row.sides
        const left = pending & 1 && !L.done ? { ...L, done: true } : L
        const right = pending & 2 && !R.done ? { ...R, done: true } : R
        if (left !== L || right !== R || (left.done && right.done)) {
          completed = { ...row, sides: { L: left, R: right }, done: left.done && right.done }
        }
      }
      if (completed === row) continue
      if (sets === entry.sets) sets = sets.slice()
      sets[si] = completed
    }
    if (sets === entry.sets) continue
    if (working === entries) working = entries.slice()
    working[ei] = { ...entry, sets }
  }
  return working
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
  const planned = side ? row.sides[side] : row
  const unit = (entry.unit || state.active.unit) === 'lb' ? 'lb' : 'kg'
  const editReps = !!row.sid && entry.mode === 'reps'
  const timed = !!row.sid && entry.mode === 'time' && row.sec > 0
  const editWeight = !row.band && (editReps || (timed && planned.w > 0))
  const key = setKey(state, { row, side })
  const draft = state.draft?.key === key && state.draft.unit === unit ? state.draft : null
  const values = {
    ...planned,
    ...(editWeight && draft?.w != null ? { w: draft.w } : {}),
    ...(editReps && draft?.r != null ? { r: draft.r } : {}),
  }
  const supported = timed || (editReps && values.r > 0)
  return { entries, entry, row, values, side, ei, si, unit, key, draft, editWeight, editReps, supported }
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

const LB_PER_KG = 2.2046226218

const SINGLE_ARM_ROWS = new Set(['0292', '1236', '2393', '4730', '4837', '9699'])
const COUNT_PROFILES = new Map([
  // Bench and incline presses, then seated pulldowns with common grips.
  ...['0025', '0757', '0758', '0314', '0321', '0324', '0150', '0197', '0198', '1047', '2291', '2616', '7583'].map(id => [id, 'down-up']),
  // Incline shoulder press and rows starting with the hands low.
  ...['5261', '0027', '0118', '3721', '0293', '0327', '5661', ...SINGLE_ARM_ROWS].map(id => [id, 'up-down']),
  // Seated cable rows with bar, V-grip or rope attachments.
  ...['0163', '0180', '0218', '0239', '0861', '1238', '1323', '2661', '6032'].map(id => [id, 'horizontal']),
  // Lever chest presses with horizontal or inclined handles.
  ...['0576', '0577', '1299', '1455', '1479', '2277', '2659', '10669', '10671'].map(id => [id, 'any-axis']),
])

export function repCountTarget(state, now, target = currentSet(state)) {
  if (!state.autoRecognize || !target?.editReps || state.active?.pausedAt || restLeft(state, now)) return null
  const exerciseId = target.entry.id
  const profile = COUNT_PROFILES.get(exerciseId)
  const singleArm = SINGLE_ARM_ROWS.has(exerciseId)
  if (!profile || (target.row.sides && !singleArm)) return null
  const { key, draft, unit } = target
  return { key, exerciseId, profile, singleArm, draft, unit }
}

export function setDetectedReps(state, expected, count, now) {
  if (!Number.isInteger(count) || count < 1) return state
  const target = repCountTarget(state, now)
  if (!target || target.key !== expected?.key || target.exerciseId !== expected.exerciseId) return state
  return { ...state, draft: { ...target.draft, key: target.key, unit: target.unit, r: count } }
}

export function adjustSet(state, expected, field, direction, now) {
  if (state.active?.pausedAt || restLeft(state, now) || (direction !== -1 && direction !== 1)) return state
  const target = currentSet(state)
  if (!target || target.key !== expected) return state
  const weight = field === 'w'
  if (weight ? !target.editWeight : field !== 'r' || !target.editReps) return state

  const previous = Number(target.values[field]) || 0
  const step = weight ? 5 * (target.unit === 'lb' ? LB_PER_KG : 1) : 1
  const minimum = weight || previous <= 0 ? 0 : 1
  const value = Math.max(minimum, Math.round((previous + step * direction) * 10000) / 10000)
  if (value === previous) return state
  return { ...state, draft: { ...target.draft, key: target.key, unit: target.unit, [field]: value } }
}

export function completeSet(state, expected, now) {
  if (!state.active || state.active.pausedAt || restLeft(state, now)) return state
  const target = currentSet(state)
  if (!target || !target.supported || expected !== target.key) return state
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
  return { ...next, cursor, draft: null, restAt: now - (state.off || 0), rest: endsAt ? { endsAt } : null }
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

function validActive(active) {
  return !active || (!!active.id && Array.isArray(active.entries) &&
    active.entries.every(entry => Array.isArray(entry?.sets) &&
      entry.sets.every(row => row && (!row.sides || (row.sides.L && row.sides.R)))))
}

export function validSnapshot(snapshot) {
  return snapshot?.v === 1 && validActive(snapshot.active)
}

export function applySnapshot(state, snapshot, stamp, receivedAt) {
  if (stamp <= state.stamp || !validSnapshot(snapshot)) return state
  const active = snapshot.active
  const sample = receivedAt - snapshot.now
  const off = Number.isFinite(sample) && Math.abs(sample) < 12 * 3600e3
    ? (state.off == null || Math.abs(sample - state.off) > 60e3 ? sample : Math.min(state.off, sample))
    : state.off
  const acked = Array.isArray(snapshot.acked) ? snapshot.acked : []
  const outbox = acked.length && state.outbox.length
    ? state.outbox.filter(event => !acked.includes(event.id))
    : state.outbox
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
  const next = {
    ...state, stamp, active: compactActive(active), off, cursor, outbox, rest,
    restAt: same ? Math.max(state.restAt, restAt) : restAt,
    haptics: snapshot.settings?.restHaptics !== false,
  }
  const recognition = snapshot.settings?.recognition
  if (typeof recognition?.enabled === 'boolean' && Number.isSafeInteger(recognition.at) && recognition.at > 0 &&
      (recognition.at > state.autoRecognizeAt || (recognition.at === state.autoRecognizeAt && state.autoRecognize && !recognition.enabled))) {
    next.autoRecognize = recognition.enabled
    next.autoRecognizeAt = recognition.at
  }
  if (next.draft && !currentSet(next)?.draft) next.draft = null
  return next
}
