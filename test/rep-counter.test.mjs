import assert from 'node:assert/strict'
import test from 'node:test'
import { repCounter, SAMPLE_GAP_MS } from '../src/lib/rep-counter.js'

function simulatedWorkout({ profile = 'down-up', axis = [0, 0, 1], motion = axis, scale = 1, jitter = false } = {}) {
  const counter = repCounter(profile)
  let at = 0
  let sampleIndex = 0

  function stroke(seconds, metres = 0, direction = motion) {
    const start = at
    while (at < start + seconds * 1000) {
      // A half-cosine displacement starts and ends at rest.
      const phase = (at - start) / (seconds * 1000)
      const acceleration = metres * Math.PI ** 2 * Math.cos(Math.PI * phase) / (2 * seconds ** 2 * 9.81)
      const [x, y, z] = axis.map((value, index) => (value + direction[index] * acceleration) * scale)
      assert.equal(counter.sample({ x, y, z }, at), true)
      at += jitter ? [16, 22, 30, 17][sampleIndex++ % 4] : 20
    }
  }

  return { counter, stroke }
}

test('counts continuous and paused presses with different sensor axes, units and intervals', () => {
  const cases = [
    { down: 0.8, up: 0.7, pause: 0 },
    { down: 2, up: 0.8, pause: 0.8, axis: [0.6, -0.8, 0], scale: 9.81, jitter: true },
  ]
  for (const { down, up, pause, ...sensor } of cases) {
    const { counter, stroke } = simulatedWorkout(sensor)
    stroke(0.7)
    assert.equal(counter.ready, true)
    stroke(0.6, 0.15)
    stroke(0.25)
    for (let i = 0; i < 5; i++) {
      stroke(down, -0.35)
      stroke(pause)
      stroke(up, 0.35)
    }
    stroke(0.6, -0.15)
    stroke(0.6)
    assert.equal(counter.count, 5)
  }
})

test('ignores a rack-only motion and a descent that never returns', () => {
  for (const unrack of [0, 0.15]) {
    const { counter, stroke } = simulatedWorkout()
    stroke(0.7)
    if (unrack) {
      stroke(0.6, unrack)
      stroke(0.25)
    }
    stroke(0.8, unrack ? -unrack : -0.35)
    stroke(2)
    assert.equal(counter.count, 0)
  }
})

test('a long sample gap invalidates the capture', () => {
  const { counter, stroke } = simulatedWorkout()
  stroke(0.7)
  stroke(0.8, -0.35)
  assert.equal(counter.sample({ x: 0, y: 0, z: 1 }, counter.lastAt + SAMPLE_GAP_MS + 1), false)
  assert.equal(counter.count, 0)
})

test('counts complete rows, pulldowns and lever presses along their expected paths', () => {
  const movements = [
    { profile: 'up-down', first: 0.28 },
    { profile: 'down-up', first: -0.45, axis: [0.6, -0.8, 0], scale: 9.81 },
    { profile: 'horizontal', first: 0.36, motion: [0.8, 0.6, 0], axis: [0.6, -0.8, 0], scale: 9.81 },
    { profile: 'horizontal', first: -0.36, motion: [0, 1, 0] },
    { profile: 'any-axis', first: 0.38, motion: [0.8, 0, 0.6] },
  ]
  for (const { first, ...sensor } of movements) {
    const { counter, stroke } = simulatedWorkout({ ...sensor, jitter: true })
    stroke(0.7)
    for (let i = 0; i < 5; i++) {
      stroke(0.75, first)
      stroke(0.30)
      stroke(i % 2 ? 1.6 : 1.1, -first)
      stroke(0.20)
    }
    stroke(0.7, first)
    stroke(1)
    assert.equal(counter.count, 5, sensor.profile)
  }
})

test('horizontal rows ignore vertical movement and a single horizontal pull', () => {
  const vertical = simulatedWorkout({ profile: 'horizontal' })
  const horizontal = simulatedWorkout({ profile: 'horizontal', motion: [1, 0, 0] })
  for (const { stroke } of [vertical, horizontal]) {
    stroke(0.7)
    stroke(0.7, 0.38)
    stroke(1.5)
  }
  vertical.stroke(0.7, -0.38)
  vertical.stroke(0.7)
  assert.equal(vertical.counter.count, 0)
  assert.equal(horizontal.counter.count, 0)
})

test('a short grip adjustment does not set the axis for the next seated row', () => {
  const { counter, stroke } = simulatedWorkout({ profile: 'horizontal', motion: [1, 0, 0] })
  stroke(0.7)
  stroke(0.25, 0.05, [0, 1, 0])
  stroke(0.8)
  stroke(0.8, 0.35)
  stroke(0.8, -0.35)
  stroke(0.6)
  assert.equal(counter.count, 1)
})
