import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import * as counter from '../src/lib/rep-counter.js'
import * as session from '../src/lib/session.js'
import * as wire from '../src/lib/wire.js'

function definition(path, dependencies) {
  const script = readFileSync(new URL(path, import.meta.url), 'utf8')
    .match(/<script>([\s\S]*?)<\/script>/)[1]
    .replace(/^import .+$/gm, '')
    .replace('export default', 'return')
  return new Function(...Object.keys(dependencies), script)(...Object.values(dependencies))
}

const now = 1_800_000_000_000
const sensorSettleMs = 120
const active = { id: 'workout', entries: [{ id: '0025', name: 'Bench', mode: 'reps', sets: [{ sid: 'set', r: 8 }] }] }
const ropeRow = { id: '1323', name: '绳索绳把坐姿划船', mode: 'reps', sets: [{ sid: 'row', w: 30, r: 12 }] }
const settle = () => new Promise(resolve => setImmediate(resolve))

function runtime(t, initial) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now })
  const intervals = new Set()
  const writes = []
  const buzzes = []
  const screen = []
  const requests = []
  const reads = []
  const sent = []
  let subscriptions = 0
  let decodedSnapshots = 0
  let sensor
  let disk = JSON.stringify(initial)
  const link = {
    getReadyState(options) { requests.push(options) },
    send({ data }) { sent.push(data) },
  }
  const dependencies = {
    ...counter, ...session, ...wire,
    snapshotReceiver() {
      const receiver = wire.snapshotReceiver()
      return { ...receiver, receive(...args) {
        const message = receiver.receive(...args)
        if (message) decodedSnapshots++
        return message
      } }
    },
    interconnect: { instance: () => link },
    storage: {
      get(options) { reads.push(options); options.success(disk) },
      set(options) { writes.push(options) },
    },
    brightness: { setKeepScreenOn: ({ keepScreenOn }) => screen.push(keepScreenOn) },
    vibrator: { vibrate: options => buzzes.push(options) },
    require: () => ({
      subscribeAccelerometer(options) { subscriptions++; sensor = options },
      unsubscribeAccelerometer() { subscriptions--; sensor = null },
    }),
    setInterval(callback) { intervals.add(callback); return callback },
    clearInterval(callback) { intervals.delete(callback) },
  }
  const app = definition('../src/app.ux', dependencies)
  const page = definition('../src/pages/index/index.ux', session)
  Object.assign(page, page.private, { $app: { $def: app } })
  function receive(stamp, workout, acked, recognition) {
    const json = JSON.stringify({ v: 1, now, active: workout, acked, settings: { recognition } })
    const n = Math.ceil(json.length / 600)
    for (let i = 0; i < n; i++) {
      const part = json.slice(i * 600, (i + 1) * 600)
      link.onmessage({ data: { v: 1, kind: 'snapshot', stamp, i, n, part } })
    }
  }
  function save() {
    const write = writes.shift()
    disk = write.value
    write.success()
    return JSON.parse(disk)
  }
  return { app, page, link, intervals, buzzes, screen, requests, reads, sent, writes, receive, save,
    subscriptions: () => subscriptions, sensor: () => sensor, decodedSnapshots: () => decodedSnapshots }
}

test('show and hide manage foreground resources while a rest still notifies in the background', async t => {
  const rest = { endsAt: now + 2000 }
  const r = runtime(t, { ...session.emptyState(), active, rest, keepAwake: true })
  r.app.onCreate()
  r.app.onShow()
  r.page.onShow()
  await settle()
  r.app.onShow()
  assert.equal(r.intervals.size, 1)
  assert.equal(r.subscriptions(), 0)
  assert.deepEqual(r.screen, [true])
  r.app.onHide()
  assert.deepEqual(r.screen, [true, false])
  assert.equal(r.intervals.size, 0)
  t.mock.timers.tick(2000)
  await settle()
  assert.equal(r.save().rest.notified, true)
  await settle()
  assert.deepEqual(r.buzzes, [{ mode: 'long' }])

  r.app.onShow()
  t.mock.timers.tick(sensorSettleMs)
  assert.equal(r.subscriptions(), 1)
  r.page.onHide()
  assert.equal(r.subscriptions(), 0)
  assert.deepEqual(r.screen, [true, false, true, false])
  r.page.onShow()
  t.mock.timers.tick(sensorSettleMs)
  assert.equal(r.subscriptions(), 1)
  const oldLinkCallback = r.link.onmessage
  r.app.onDestroy()
  assert.equal(r.intervals.size, 0)
  assert.equal(r.subscriptions(), 0)
  assert.deepEqual(r.screen, [true, false, true, false, true, false])
  assert.equal(r.link.onmessage, null)
  oldLinkCallback({ data: null })
})

function sampleRep(t, sensor, motion = [0, 0, -1]) {
  let at = 0
  let phaseStart = 0
  for (const [seconds, metres] of [[0.7, 0], [0.8, 0.35], [0.7, -0.35], [0.6, 0]]) {
    const phaseEnd = phaseStart + seconds * 1000
    while (at < phaseEnd) {
      const phase = (at - phaseStart) / (seconds * 1000)
      const acceleration = metres * Math.PI ** 2 * Math.cos(Math.PI * phase) / (2 * seconds ** 2 * 9.81)
      const [x, y, z] = motion.map(value => value * acceleration)
      sensor.callback({ x, y, z: 1 + z })
      at += 60
      t.mock.timers.tick(60)
    }
    phaseStart = phaseEnd
  }
}

test('the home switch persists the recognition preference and leaves manual recording available', async t => {
  const initial = session.emptyState()
  delete initial.autoRecognize
  const r = runtime(t, initial)
  r.app.onCreate()
  r.app.onShow()
  r.page.onShow()
  await settle()
  assert.equal(r.page.autoRecognize, true)

  r.page.toggleAutoRecognize()
  await settle()
  r.writes.shift().fail()
  await settle()
  assert.equal(r.page.autoRecognize, true)

  r.page.toggleAutoRecognize()
  await settle()
  assert.equal(r.save().autoRecognize, false)
  await settle()
  assert.equal(r.page.autoRecognize, false)

  r.app.onDestroy()
  r.app.onCreate()
  r.app.onShow()
  r.page.onShow()
  await settle()
  assert.equal(r.page.autoRecognize, false)
  r.receive(1, active)
  await settle()
  r.save()
  await settle()
  t.mock.timers.tick(sensorSettleMs)
  assert.equal(r.subscriptions(), 0)
  assert.deepEqual(r.screen, [])
  assert.equal(r.page.countLabel, '')
  assert.equal(r.page.canComplete, true)
  r.page.adjust('r', 1)
  await settle()
  assert.equal(r.save().draft.r, 9)
  await settle()

  r.receive(2, null)
  await settle()
  r.save()
  await settle()
  r.page.toggleAutoRecognize()
  await settle()
  assert.equal(r.save().autoRecognize, true)
  await settle()
  r.receive(3, active)
  await settle()
  r.save()
  await settle()
  t.mock.timers.tick(sensorSettleMs)
  assert.equal(r.subscriptions(), 1)
  r.app.onDestroy()
})

test('sends a saved switch change and rejects an older phone preference on reconnect', async t => {
  const r = runtime(t, session.emptyState())
  r.app.onCreate()
  r.app.onShow()
  r.page.onShow()
  await settle()
  r.page.toggleAutoRecognize()
  await settle()
  r.save()
  await settle()
  assert.equal(r.sent.length, 0)

  r.link.onopen()
  assert.deepEqual(r.sent.at(-1), { v: 1, kind: 'hello', recognition: { enabled: false, at: now } })
  r.receive(1, active, undefined, { enabled: true, at: now - 1 })
  await settle()
  assert.equal(r.save().autoRecognize, false)
  await settle()
  assert.equal(r.page.autoRecognize, false)

  r.receive(2, active, undefined, { enabled: true, at: now + 1 })
  await settle()
  r.save()
  await settle()
  t.mock.timers.tick(sensorSettleMs)
  assert.equal(r.subscriptions(), 1)

  r.receive(3, active, undefined, { enabled: false, at: now + 1 })
  await settle()
  r.save()
  await settle()
  t.mock.timers.tick(sensorSettleMs)
  assert.equal(r.subscriptions(), 0)
  assert.equal(r.page.countLabel, '')
  assert.equal(r.page.canComplete, true)

  r.receive(4, null)
  await settle()
  r.save()
  await settle()
  r.page.toggleAutoRecognize()
  await settle()
  r.save()
  await settle()
  assert.deepEqual(r.sent.at(-1).recognition, { enabled: true, at: now + 2 * sensorSettleMs })
  r.app.onDestroy()
})

test('automatically counts and fills reps only when the result is tapped', async t => {
  const entry = active.entries[0]
  const workout = { ...active, unit: 'lb', entries: [{ ...entry, sets: [{ ...entry.sets[0], w: 225.45 }] }] }
  const r = runtime(t, { ...session.emptyState(), active: workout })
  r.app.onCreate()
  r.app.onShow()
  r.page.onShow()
  await settle()
  t.mock.timers.tick(sensorSettleMs)

  assert.equal(r.subscriptions(), 1)
  assert.deepEqual(r.screen, [true])
  assert.equal(r.page.countLabel, '稳住手腕，正在准备')
  assert.equal(r.page.weight, '225.45')
  assert.equal(r.page.weightUnit, 'lb')
  const sensor = r.sensor()
  assert.equal(sensor.interval, 'ui')
  sampleRep(t, sensor)
  assert.equal(r.page.countResult, '识别到 1 次')
  assert.equal(r.page.reps, '8')
  assert.equal(r.page.canComplete, true)
  assert.equal(r.writes.length, 0)
  assert.deepEqual(r.screen, [true])

  let result = r.page.countResult
  const changes = []
  Object.defineProperty(r.page, 'countResult', {
    get() { return result },
    set(value) { changes.push(value); result = value },
  })
  r.page.onShow()
  assert.deepEqual(changes, [])

  r.page.useCount()
  r.page.useCount()
  t.mock.timers.tick(sensorSettleMs)
  assert.equal(r.subscriptions(), 0)
  assert.deepEqual(r.screen, [true, false])
  await settle()
  assert.equal(r.writes.length, 1)
  r.writes.shift().fail()
  await settle()
  assert.equal(r.page.countResult, '识别到 1 次')
  assert.equal(r.page.reps, '8')

  r.page.useCount()
  await settle()
  const saved = r.save()
  assert.equal(saved.draft.r, 1)
  assert.equal(saved.outbox.length, 0)
  await settle()
  assert.equal(r.page.reps, '1')
  assert.equal(r.page.countLabel, '已填入 1 次')
  sensor.fail()
  assert.equal(r.subscriptions(), 0)

  r.page.adjust('r', 1)
  await settle()
  assert.equal(r.save().draft.r, 2)
  await settle()
  r.page.complete()
  await settle()
  assert.equal(r.save().outbox[0].r, 2)
  await settle()
  r.app.onDestroy()
})

test('the next eligible set starts automatically after completing a set without using the result', async t => {
  const entry = active.entries[0]
  const workout = { ...active, entries: [{ ...entry, sets: [...entry.sets, { sid: 'next', r: 6 }] }] }
  const r = runtime(t, { ...session.emptyState(), active: workout })
  r.app.onCreate()
  r.app.onShow()
  r.page.onShow()
  await settle()
  t.mock.timers.tick(sensorSettleMs)

  const firstSensor = r.sensor()
  sampleRep(t, firstSensor)
  assert.equal(r.page.countResult, '识别到 1 次')
  r.page.complete()
  await settle()
  assert.equal(r.save().outbox[0].r, 8)
  await settle()

  assert.equal(r.page.key, 'workout/next/')
  assert.equal(r.subscriptions(), 1)
  assert.equal(r.sensor(), firstSensor)
  assert.equal(r.page.countResult, '')
  assert.equal(r.page.reps, '6')
  assert.deepEqual(r.screen, [true])
  r.sensor().fail()
  assert.equal(r.subscriptions(), 1)
  t.mock.timers.tick(sensorSettleMs)
  for (const tick of r.intervals) tick()
  assert.equal(r.page.countLabel, '传感器不可用，请手动记录')
  assert.equal(r.page.canComplete, true)
  assert.equal(r.subscriptions(), 0)
  assert.deepEqual(r.screen, [true, false])
  r.app.onDestroy()
})

test('switching from bench press to rope seated row on the phone reuses the native sensor stream', async t => {
  const workout = { ...active, cur: 0, entries: [...active.entries, ropeRow] }
  const r = runtime(t, session.emptyState())
  r.app.onCreate()
  r.app.onShow()
  r.page.onShow()
  await settle()
  r.receive(1, workout)
  await settle()
  r.save()
  await settle()

  t.mock.timers.tick(sensorSettleMs)
  const sensor = r.sensor()
  sampleRep(t, sensor)
  assert.equal(r.page.countResult, '识别到 1 次')
  r.receive(2, { ...workout, cur: 1 })
  await settle()
  r.save()
  await settle()

  assert.equal(r.page.exercise, ropeRow.name)
  assert.equal(r.page.countResult, '')
  assert.equal(r.page.reps, '12')
  assert.equal(r.sensor(), sensor)
  assert.deepEqual(r.screen, [true])
  sampleRep(t, sensor, [0, 1, 0])
  assert.equal(r.page.countResult, '识别到 1 次')
  assert.equal(r.sensor(), sensor)
  r.page.useCount()
  await settle()
  assert.equal(r.save().draft.key, 'workout/row/')
  await settle()
  r.app.onDestroy()
})

test('switching from a manual set defers sensor startup and cancels it when the page hides', async t => {
  const manual = { ...active.entries[0], id: 'manual', name: 'Manual' }
  const workout = { ...active, cur: 0, entries: [manual, ropeRow] }
  const r = runtime(t, { ...session.emptyState(), active: workout })
  r.app.onCreate()
  r.app.onShow()
  r.page.onShow()
  await settle()
  r.receive(1, { ...workout, cur: 1 })
  await settle()
  r.save()
  await settle()

  assert.equal(r.page.exercise, ropeRow.name)
  assert.equal(r.subscriptions(), 0)
  assert.deepEqual(r.screen, [true])
  r.page.onHide()
  t.mock.timers.tick(sensorSettleMs)
  assert.equal(r.subscriptions(), 0)
  assert.deepEqual(r.screen, [true, false])
  r.page.onShow()
  t.mock.timers.tick(sensorSettleMs)
  assert.equal(r.subscriptions(), 1)
  r.app.onDestroy()
  assert.equal(r.subscriptions(), 0)
})

test('the new exercise families automatically detect and apply repetitions', async t => {
  const exercises = [
    ['0757', '史密斯上斜卧推', [0, 0, -1]],
    ['0576', '杠杆推胸', [0.8, 0, 0.6]],
    ['0314', '上斜哑铃卧推', [0, 0, -1]],
    ['5261', '哑铃上斜推举', [0, 0, 1]],
    ['1323', '绳索坐姿划船', [0, 1, 0]],
    ['0027', '杠铃俯身划船', [0, 0, 1]],
    ['0293', '哑铃划船', [0, 0, 1]],
    ['0198', '高位下拉', [0, 0, -1]],
  ]
  for (const [id, name, motion] of exercises) {
    await t.test(name, async subtest => {
      const workout = { ...active, entries: [{ ...active.entries[0], id, name }] }
      const r = runtime(subtest, { ...session.emptyState(), active: workout })
      r.app.onCreate()
      r.app.onShow()
      r.page.onShow()
      await settle()
      subtest.mock.timers.tick(sensorSettleMs)

      assert.deepEqual(r.screen, [true])
      assert.equal(r.subscriptions(), 1)
      sampleRep(subtest, r.sensor(), motion)
      assert.equal(r.page.countResult, '识别到 1 次')
      assert.equal(r.page.reps, '8')
      r.page.useCount()
      await settle()
      assert.equal(r.save().draft.r, 1)
      await settle()
      assert.equal(r.page.reps, '1')
      assert.deepEqual(r.screen, [true, false])
      r.app.onDestroy()
    })
  }
})

test('a single-arm dumbbell row starts a fresh count when the side changes', async t => {
  const sets = [{ sid: 'set', sides: { L: { r: 8 }, R: { r: 8 } } }]
  const workout = { ...active, entries: [{ ...active.entries[0], id: '0292', sets }] }
  const r = runtime(t, { ...session.emptyState(), active: workout })
  r.app.onCreate()
  r.app.onShow()
  r.page.onShow()
  await settle()
  t.mock.timers.tick(sensorSettleMs)

  assert.equal(r.page.key, 'workout/set/L')
  assert.equal(r.page.countLabel, '手环请戴在划船侧手腕')
  const firstSensor = r.sensor()
  sampleRep(t, firstSensor, [0, 0, 1])
  r.page.useCount()
  await settle()
  assert.equal(r.save().draft.key, 'workout/set/L')
  await settle()
  r.page.complete()
  await settle()
  const [left] = r.save().outbox
  assert.equal(left.side, 'L')
  assert.equal(left.r, 1)
  await settle()

  assert.equal(r.page.key, 'workout/set/R')
  assert.equal(r.sensor(), firstSensor)
  assert.equal(r.page.countResult, '')
  assert.equal(r.page.reps, '8')
  r.app.onDestroy()
})

test('the counting time limit releases the screen and retains the current result', async t => {
  const r = runtime(t, { ...session.emptyState(), active })
  r.app.onCreate()
  r.app.onShow()
  r.page.onShow()
  await settle()
  t.mock.timers.tick(sensorSettleMs)

  const sensor = r.sensor()
  sampleRep(t, sensor)
  const result = r.page.countResult
  assert.equal(result, '识别到 1 次')
  while (Date.now() < now + 180_000) {
    sensor.callback({ x: 0, y: 0, z: 1 })
    t.mock.timers.tick(500)
  }
  for (const tick of r.intervals) tick()
  t.mock.timers.tick(sensorSettleMs)
  assert.deepEqual(r.screen, [true, false])
  assert.equal(r.subscriptions(), 0)
  assert.equal(r.page.countResult, result)
  r.page.useCount()
  await settle()
  assert.equal(r.save().draft.r, 1)
  await settle()
  r.app.onDestroy()
})

test('slow storage retains only the latest waiting snapshot and merges acknowledgements', async t => {
  const workout = { ...active, entries: Array.from({ length: 16 }, (_, i) => ({
    ...active.entries[0], name: `Exercise ${i + 1}`, sets: Array.from({ length: 16 }, (_, j) => ({
      sid: `exercise-${i + 1}-set-${j + 1}`, w: 62.5, r: 8, restSec: 60,
    })),
  })) }
  const outbox = ['first', 'second'].map(id => ({ id, type: 'rest', wid: active.id }))
  const r = runtime(t, { ...session.emptyState(), active, outbox })
  r.app.onCreate()
  await settle()
  r.receive(1, workout)
  await settle()
  assert.equal(r.writes.length, 1)
  for (let i = 0; i < 25; i++) r.receive(1, workout)
  assert.equal(r.decodedSnapshots(), 1)
  for (let stamp = 2; stamp <= 25; stamp++) {
    r.receive(stamp, workout, stamp === 2 ? ['first'] : stamp === 25 ? ['second'] : [])
  }
  await settle()
  assert.equal(r.writes.length, 1)
  assert.equal(r.save().stamp, 1)
  await settle()
  assert.equal(r.writes.length, 1)
  const latest = r.save()
  assert.equal(latest.stamp, 25)
  assert.deepEqual(latest.outbox, [])
  await settle()
  assert.equal(r.writes.length, 0)
  r.app.onDestroy()
})

test('foreground polling updates the countdown once per second and leaves a stable page alone', async t => {
  const rest = { endsAt: now + 3000 }
  const r = runtime(t, { ...session.emptyState(), active, rest })
  const render = r.page.renderSession.bind(r.page)
  let renders = 0
  r.page.renderSession = (...args) => { renders++; render(...args) }
  r.app.onCreate()
  r.page.onShow()
  r.app.onShow()
  await settle()
  const tick = () => {
    t.mock.timers.tick(500)
    for (const run of r.intervals) run()
  }
  const initialRenders = renders
  assert.equal(r.page.clock, '0:03')
  tick()
  assert.equal(renders, initialRenders)
  tick()
  assert.equal(r.page.clock, '0:02')
  assert.equal(renders, initialRenders + 1)
  for (let i = 0; i < 4; i++) tick()
  assert.equal(r.page.clock, '0:00')
  t.mock.timers.tick(sensorSettleMs)
  assert.equal(r.subscriptions(), 1)
  await settle()
  r.save()
  await settle()
  r.app.onDestroy()
})

test('repeated foreground callbacks share a pending connection check', async t => {
  const r = runtime(t, session.emptyState())
  r.app.onCreate()
  await settle()
  assert.equal(r.requests.length, 1)
  r.app.onShow()
  r.app.onShow()
  assert.equal(r.requests.length, 1)
  t.mock.timers.tick(15_000)
  r.app.onShow()
  assert.equal(r.requests.length, 2)
  r.requests[0].fail(null, 204)
  r.app.onShow()
  assert.equal(r.requests.length, 2)
  r.app.onDestroy()
})

test('reopening waits for a native write and ignores callbacks from the old app instance', async t => {
  const r = runtime(t, { ...session.emptyState(), active })
  r.app.onCreate()
  await settle()
  const oldRequest = r.requests[0]
  r.app.completeGroup('workout/set/')
  await settle()
  r.app.onDestroy()
  r.app.onCreate()
  r.app.onShow()
  await settle()
  assert.equal(r.reads.length, 1)
  assert.equal(r.save().outbox.length, 1)
  await settle()
  assert.equal(r.reads.length, 2)

  let rendered
  const currentView = { renderSession(state, meta) { rendered = { state, meta } } }
  const oldView = { renderSession() {} }
  r.app.watchSession(oldView)
  r.app.watchSession(currentView)
  r.app.unwatchSession(oldView)
  oldRequest.success({ status: 1 })
  assert.equal(rendered.meta.linkNote, '正在连接手机')
  r.requests.at(-1).success({ status: 1 })
  assert.equal(rendered.meta.linkNote, '等待手机训练数据')
  assert.equal(rendered.state.outbox.length, 1)
  r.app.onDestroy()
})
