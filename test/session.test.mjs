import assert from 'node:assert/strict'
import test from 'node:test'
import { applySnapshot, changeRest, completeSet, currentSet, emptyState, restLeft, setKey } from '../src/lib/session.js'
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
  const offline = tick(JSON.parse(JSON.stringify(first)), now + 45_000)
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

test('the receiver accepts reordered chunks and ignores duplicates and superseded chunks', () => {
  const receive = snapshotReceiver()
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
