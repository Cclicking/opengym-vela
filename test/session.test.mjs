import assert from 'node:assert/strict'
import test from 'node:test'
import { adjustSet, applySnapshot, changeRest, completeSet, currentSet, emptyState, repCountTarget, restLeft, restoreState, setDetectedReps, setKey } from '../src/lib/session.js'
import { snapshotReceiver } from '../src/lib/wire.js'

const now = 1_800_000_000_000
const active = {
  id: 'workout-1', cur: 0, unit: 'kg', entries: [{
    id: '0025', name: '卧推', mode: 'reps', sets: ['s-1', 's-2', 's-3'].map(sid => ({ sid, w: 60, r: 8, restSec: 45 })),
  }],
}
const snapshot = { v: 1, now, active }
const start = () => applySnapshot(emptyState(), snapshot, 1, now)
const tick = (state, at = now) => completeSet(state, setKey(state), at)

test('the offline outbox survives reopening and an old snapshot until the phone acknowledges it', () => {
  const first = tick(start())
  assert.equal(first.outbox[0].sid, 's-1')
  assert.equal(restLeft(first, now), 45)
  const offline = tick(restoreState(emptyState(), JSON.parse(JSON.stringify(first))), now + 45_000)
  const stale = applySnapshot(offline, snapshot, 2, now + 46_000)
  assert.equal(currentSet(stale).row.sid, 's-3')
  assert.deepEqual(stale.outbox.map(event => event.sid), ['s-1', 's-2'])
  const finished = applySnapshot(stale, { ...snapshot, active: null }, 3, now + 47_000)
  assert.equal(finished.active, null)
  assert.equal(finished.outbox.length, 2)
  const confirmed = applySnapshot(finished, { ...snapshot, active: null, acked: finished.outbox.map(event => event.id) }, 4, now + 48_000)
  assert.equal(confirmed.outbox.length, 0)
})

test('a rest update uses an absolute deadline and yields to a newer phone pause', () => {
  const first = tick(start())
  const extended = changeRest(first, 15, now + 1000)
  assert.equal(extended.outbox[1].endsAt, now + 60_000)
  assert.equal(restLeft(extended, now + 15_000), 45)
  const paused = applySnapshot(extended, { ...snapshot, active: { ...active, restAt: now + 2000, restPaused: true, restLeft: 58 } }, 2, now + 2000)
  assert.equal(restLeft(paused, now + 65_000), 58)
  assert.equal(changeRest(paused, 0, now + 3000), paused)
  const skipped = changeRest(extended, 0, now + 2000)
  assert.equal(skipped.outbox[2].endsAt, null)
  assert.equal(restLeft(skipped, now + 2000), 0)
})

test('a repeated tap for the preceding row cannot log the next group', () => {
  const original = start()
  const first = tick(original)
  const skipped = changeRest(first, 0, now + 1000)
  assert.equal(completeSet(skipped, setKey(original), now + 2000), skipped)
})

test('quick edits survive a restart and a snapshot, then go into the completed set only', () => {
  const original = start()
  const key = setKey(original)
  const heavier = adjustSet(original, key, 'w', 1, now)
  const edited = adjustSet(heavier, key, 'r', -1, now)
  assert.equal(edited.outbox.length, 0)
  const reopened = JSON.parse(JSON.stringify(edited))
  const refreshed = applySnapshot(reopened, snapshot, 2, now + 100)
  assert.equal(currentSet(refreshed).values.w, 65)
  assert.equal(currentSet(refreshed).values.r, 7)

  const done = tick(refreshed, now + 200)
  const [{ w, r, sid }] = done.outbox
  assert.deepEqual({ w, r, sid }, { w: 65, r: 7, sid: 's-1' })
  assert.equal(done.draft, null)
  assert.equal(currentSet(done).values.w, 60)
  assert.equal(currentSet(done).values.r, 8)
  assert.equal(adjustSet(done, setKey(done), 'r', 1, now + 1000), done)
  assert.equal(adjustSet(done, key, 'r', 1, now + 46_000), done)
})

test('quick edits respect the exercise unit, set side and minimums', () => {
  const row = { sid: 's-1', sides: { L: { w: 10, r: 1 }, R: { w: 20, r: 2 } } }
  const entries = [{ ...active.entries[0], unit: 'lb', sets: [row] }]
  const original = applySnapshot(emptyState(), { ...snapshot, active: { ...active, entries } }, 1, now)
  const key = setKey(original)
  assert.equal(adjustSet(original, key, 'r', -1, now), original)
  const heavier = adjustSet(original, key, 'w', 1, now)
  assert.equal(currentSet(heavier).values.w, 21.0231)
  const lighter = adjustSet(original, key, 'w', -1, now)
  assert.equal(currentSet(lighter).values.w, 0)

  const done = tick(lighter)
  const [{ w, r, side }] = done.outbox
  assert.deepEqual({ w, r, side }, { w: 0, r: 1, side: 'L' })
  const right = currentSet(done)
  assert.equal(right.side, 'R')
  assert.equal(right.values.w, 20)
  assert.equal(right.values.r, 2)
  assert.equal(adjustSet(done, key, 'w', 1, now), done)
})

test('an empty rep target can be filled, and a pause prevents editing', () => {
  const sets = [{ sid: 's-1', w: 0, r: 0 }]
  const workout = { ...active, entries: [{ ...active.entries[0], sets }] }
  const state = applySnapshot(emptyState(), { ...snapshot, active: workout }, 1, now)
  assert.equal(tick(state), state)
  const edited = adjustSet(state, setKey(state), 'r', 1, now)
  assert.equal(tick(edited).outbox[0].r, 1)
  const paused = applySnapshot(edited, { ...snapshot, active: { ...workout, pausedAt: now } }, 2, now)
  assert.equal(adjustSet(paused, setKey(paused), 'r', 1, now), paused)
})

test('detected reps fill the current bench draft and remain editable before syncing', () => {
  const original = start()
  const target = repCountTarget(original, now)
  const { key } = target
  const heavier = adjustSet(original, key, 'w', 1, now)
  const counted = setDetectedReps(heavier, target, 10, now)
  assert.equal(counted.outbox.length, 0)
  const corrected = adjustSet(counted, key, 'r', -1, now)
  const done = tick(corrected)
  const [{ w, r, sid }] = done.outbox
  assert.deepEqual({ w, r, sid }, { w: 65, r: 9, sid: 's-1' })
  assert.equal(repCountTarget(done, now), null)
  assert.equal(setDetectedReps(done, target, 10, now + 46_000), done)
  assert.equal(setDetectedReps(original, target, 0, now), original)

  const other = { ...active, entries: [{ ...active.entries[0], id: '1234' }] }
  const changed = applySnapshot(original, { ...snapshot, active: other }, 2, now)
  assert.equal(repCountTarget(changed, now), null)
  assert.equal(setDetectedReps(changed, target, 10, now), changed)

  const row = { ...active, entries: [{ ...active.entries[0], id: '0027' }] }
  const replaced = applySnapshot(original, { ...snapshot, active: row }, 2, now)
  assert.equal(repCountTarget(replaced, now).key, key)
  assert.equal(setDetectedReps(replaced, target, 10, now), replaced)
})

test('the receiver accepts reordered chunks and ignores duplicates and superseded chunks', () => {
  const { receive } = snapshotReceiver()
  const message = JSON.stringify(snapshot)
  const fragments = [message.slice(0, 75), message.slice(75)]
  const part = (stamp, i) => JSON.stringify({ v: 1, kind: 'snapshot', stamp, i, n: 2, part: fragments[i] })
  assert.equal(receive(part(1, 0), 0, now), null)
  assert.equal(receive(part(2, 1), 0, now + 10), null)
  assert.equal(receive(part(1, 1), 0, now + 20), null)
  assert.equal(receive(part(2, 1), 0, now + 30), null)
  assert.deepEqual(receive(part(2, 0), 0, now + 40), { stamp: 2, at: now + 10, snapshot })
  assert.equal(receive(part(2, 0), 2, now + 50), null)
})

test('incomplete snapshots expire without traffic and can be cleared on disconnect', t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now })
  const { receive, clear } = snapshotReceiver()
  const part = (i, text) => ({ v: 1, kind: 'snapshot', stamp: 1, i, n: 2, part: text })
  assert.equal(receive(part(0, '{"v":'), 0, Date.now()), null)
  t.mock.timers.tick(30_000)
  // The callback cleared the fragment, even with a clock moving back.
  t.mock.timers.setTime(now)
  assert.equal(receive(part(1, '1}'), 0, Date.now()), null)
  clear()
  assert.equal(receive(part(0, '{"v":'), 0, Date.now()), null)
  assert.deepEqual(receive(part(1, '1}'), 0, Date.now()), { stamp: 1, at: now, snapshot: { v: 1 } })
})

test('old storage compacts the workout while preserving explicit zeroes, drafts and offline progress', () => {
  const initial = start()
  const saved = {
    ...initial,
    active: {
      ...active, name: 'Workout', rest: { endsAt: now + 60_000, total: 60 }, restAt: now,
      entries: [{ ...active.entries[0], sets: [
        { sid: 's-1', w: 0, r: 8, sec: null, done: false, warmup: false, restSec: 45, transitionSec: 0 },
        { sid: 's-2', w: 0, r: 8, restSec: 45 },
      ] }, { id: '00', name: 'Next', mode: 'reps', sets: [{ sid: 's-3', w: 0, r: 8 }] }],
    },
  }
  const compact = restoreState(emptyState(), JSON.parse(JSON.stringify(saved)))
  assert.ok(JSON.stringify(compact).length < JSON.stringify(saved).length)
  assert.strictEqual(currentSet(compact).entries, compact.active.entries)
  const first = tick(compact)
  assert.equal(first.outbox[0].w, 0)
  assert.equal(first.rest.endsAt, now + 45_000)
  assert.strictEqual(currentSet(first).entries[1], compact.active.entries[1])
  const second = tick(first, now + 45_000)
  assert.equal(second.rest.endsAt, now + 90_000)

  const transitioning = { ...compact, active: { ...compact.active, entries: [
    { ...compact.active.entries[0], sets: [compact.active.entries[0].sets[0]] },
    compact.active.entries[1],
  ] } }
  assert.equal(tick(transitioning).rest, null)
  const draft = adjustSet(first, setKey(first), 'r', 1, now + 45_000)
  const reopened = restoreState(emptyState(), JSON.parse(JSON.stringify(draft)))
  assert.deepEqual(reopened.outbox, first.outbox)
  assert.equal(currentSet(reopened).values.r, 9)
})
