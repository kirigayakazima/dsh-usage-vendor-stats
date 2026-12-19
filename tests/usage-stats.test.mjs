import test from 'node:test'
import assert from 'node:assert/strict'
import plugin from '../lib/index.js'

// The Host half is plain ESM with no runtime dependencies. These tests drive it through
// its public web route with a minimal Cordis context, so they also work on DSH 0.3 where
// `ctx.sessionProjections.restore()` (the old data source) no longer exists.

const DAY = new Date()
DAY.setHours(12, 0, 0, 0)
const T = DAY.getTime()

function ev(seq, type, time, data) {
  return { seq, type, time, data }
}

function msg(time, { provider, model, outputTokens, inputTokens = 0, cacheReadTokens = 0, stream = [] }) {
  return {
    turn: 1,
    step: 1,
    usage: { inputTokens, outputTokens, cacheReadTokens },
    stream,
    message: {
      role: 'assistant',
      content: [],
      source: { kind: 'model', provider, model },
    },
  }
}

function createHarness(sessions) {
  const routes = new Map()
  const listeners = new Map()
  const sessionQuery = {
    async listSessions() {
      return Array.from(sessions.keys(), (id) => ({ header: { id } }))
    },
    async readSession(id) {
      const s = sessions.get(id)
      return s === undefined ? undefined : { events: s.events.slice() }
    },
  }
  const ctx = {
    // Cordis exposes injected services as context properties as well as through get().
    sessionQuery,
    get(key) {
      if (key === 'webServer') {
        return {
          register(route) {
            routes.set(route.path, route)
            return () => {}
          },
        }
      }
      if (key === 'sessionQuery') {
        return sessionQuery
      }
      // Deliberately no sessionProjections / sessions service: DSH 0.3+ compatibility
      // must come from the durable events themselves.
      return undefined
    },
    on(name, fn) {
      if (!listeners.has(name)) listeners.set(name, [])
      listeners.get(name).push(fn)
    },
    effect(fn) {
      fn()
    },
    timeout() {
      return Promise.resolve()
    },
  }
  plugin.apply(ctx)

  function snapshot() {
    let body = ''
    const res = {
      statusCode: 0,
      setHeader() {},
      end(chunk) { body += chunk === undefined ? '' : chunk },
    }
    routes.get('/api/usage-vendor-stats').handler({ method: 'GET' }, res)
    assert.equal(res.statusCode, 200)
    return JSON.parse(body)
  }

  async function waitFor(predicate, label) {
    for (let i = 0; i < 200; i++) {
      const snap = snapshot()
      if (predicate(snap)) return snap
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    assert.fail('timed out waiting for ' + label)
  }

  function emit(id, event) {
    const s = sessions.get(id)
    s.events.push(event)
    for (const fn of listeners.get('session/event') || []) fn({ id }, event)
  }

  return { snapshot, waitFor, emit }
}

function workBuddyTurnOne() {
  return [
    ev(1, 'step/start', T + 0, { turn: 1, step: 1 }),
    ev(2, 'assistant/message', T + 600, msg(T + 600, {
      provider: 'workbuddy',
      model: 'deepseek-v4.1-flash',
      inputTokens: 50,
      cacheReadTokens: 20,
      outputTokens: 100,
      stream: [
        // block-start is not a token; it must not become the TTFT boundary.
        { type: 'chunk', time: T + 100, chunk: { type: 'block-start', index: 0, blockType: 'reasoning' } },
        // packed run: first member is empty, second lands 20 ms after time0.
        { type: 'reasoning-chunks', time0: T + 300, index: 0, dt: [20], texts: ['', 'Hi'] },
      ],
    })),
    ev(3, 'tool/call', T + 1700, { callId: 'call-1', name: 'pwsh' }),
    ev(4, 'tool/result', T + 1950, { message: { role: 'tool', source: { callId: 'call-1' } } }),
    ev(5, 'step/end', T + 2000, { turn: 1, step: 1 }),
  ]
}

function otherTurnTwo(offset) {
  const a = offset
  return [
    ev(1, 'step/start', a + 0, { turn: 1, step: 1 }),
    // First token arrived on a failed attempt and must survive the retry.
    ev(2, 'assistant/attempt', a + 150, {
      turn: 1,
      step: 1,
      stream: [{ type: 'reasoning-chunks', time0: a + 200, index: 0, dt: [], texts: ['partial'] }],
    }),
    ev(3, 'assistant/message', a + 1000, msg(a + 1000, {
      provider: 'qwen4',
      model: 'Qwen-test',
      inputTokens: 10,
      outputTokens: 50,
      stream: [{ type: 'chunk', time: a + 500, chunk: { type: 'text-delta', index: 0, text: 'later' } }],
    })),
    ev(4, 'step/end', a + 1050, { turn: 1, step: 1 }),
    ev(5, 'step/start', a + 1100, { turn: 2, step: 1 }),
    // No token-delta at all: wall time still counts, but there is no TTFT/decode sample.
    ev(6, 'assistant/message', a + 1400, {
      ...msg(a + 1400, {
        provider: 'other',
        model: 'mystery',
        inputTokens: 5,
        outputTokens: 20,
        stream: [{ type: 'chunk', time: a + 1200, chunk: { type: 'block-start', index: 0, blockType: 'reasoning' } }],
      }),
      turn: 2,
    }),
    ev(7, 'step/end', a + 1500, { turn: 2, step: 1 }),
    ev(8, 'turn/end', a + 1510, { turn: 2 }),
  ]
}

const near = (actual, expected, eps = 1e-9) => {
  assert.equal(typeof actual, 'number')
  assert.ok(Math.abs(actual - expected) <= eps, `${actual} ≉ ${expected}`)
}

test('DSH 0.3 fallback: folds TTFT, decode speed and tool wall time from durable events', async () => {
  const sessions = new Map([
    ['s1', { events: workBuddyTurnOne() }],
    ['s2', { events: otherTurnTwo(T + 100000) }],
  ])
  const h = createHarness(sessions)
  const snap = await h.waitFor((s) => s.scan.done && s.scan.scanned === 2, 'baseline')

  assert.equal(snap.scan.failed, 0)
  const health = snap.health
  assert.equal(health.sessionsRead, 2)
  near(health.llmMs, 600 + 1000 + 300)
  near(health.toolMs, 250)
  near(health.ttftMs, 320 + 200)
  assert.equal(health.ttftSteps, 2)
  near(health.avgTtftMs, 260)
  near(health.decodeMs, 280 + 800)
  near(health.decodeTokens, 150)
  // 150 output tokens over 1.08 s of decode wall time = 138.888… tok/s.
  near(health.genTokensPerSec, 150 / 1.08)
  assert.equal(health.steps, 3)
  assert.equal(health.turns, 3)
  assert.equal(health.peakContext, 70)

  const speedOf = (entity) => entity.decodeTokens / (entity.decodeMs / 1000)
  const byVendor = new Map(snap.vendors.map((v) => [v.id, v]))
  near(speedOf(byVendor.get('workbuddy')), 100 / 0.28)
  near(speedOf(byVendor.get('qwen4')), 50 / 0.8)
  assert.equal(byVendor.get('other').decodeMs, 0)
  assert.equal(byVendor.get('other').decodeTokens, 0)

  const wb = snap.models.find((m) => m.key === 'workbuddy/deepseek-v4.1-flash')
  near(speedOf(wb), 100 / 0.28)

  // Per-day attribution is what powers the range-scoped vendor/model tok/s columns.
  assert.equal(snap.byDay.length, 1)
  const day = snap.byDay[0]
  const dayWb = day.byVendor.find((v) => v.vendorId === 'workbuddy')
  near(speedOf(dayWb), 100 / 0.28)
  near(dayWb.decodeMs, 280)
  const dayModel = day.byModel.find((m) => m.modelKey === 'workbuddy/deepseek-v4.1-flash')
  near(speedOf(dayModel), 100 / 0.28)
  const dayQwen = day.byVendor.find((v) => v.vendorId === 'qwen4')
  near(speedOf(dayQwen), 50 / 0.8)

  // Token accounting still uses the original fields.
  assert.equal(snap.totals.calls, 3)
  assert.equal(snap.totals.output, 170)
  assert.equal(byVendor.get('workbuddy').input, 50)
  assert.equal(byVendor.get('workbuddy').cacheRead, 20)

  // ---- live feed: only new events are folded, with raw text-delta as the first token ----
  const L = T + 3000
  const live = [
    ev(6, 'step/start', L, { turn: 2, step: 1 }),
    ev(7, 'assistant/message', L + 600, {
      ...msg(L + 600, {
        provider: 'workbuddy',
        model: 'deepseek-v4.1-flash',
        inputTokens: 10,
        outputTokens: 50,
        stream: [{ type: 'chunk', time: L + 100, chunk: { type: 'text-delta', index: 0, text: 'hello' } }],
      }),
      turn: 2,
    }),
    ev(8, 'tool/call', L + 700, { callId: 'call-2', name: 'read' }),
    ev(9, 'tool/result', L + 900, { message: { role: 'tool', source: { callId: 'call-2' } } }),
    ev(10, 'step/end', L + 1000, { turn: 2, step: 1 }),
    ev(11, 'turn/end', L + 1010, { turn: 2 }),
  ]
  for (const e of live) h.emit('s1', e)
  const after = await h.waitFor((s) => s.totals.calls === 4 && s.health.steps === 4, 'live fold')

  near(after.health.llmMs, 2500)
  near(after.health.toolMs, 450)
  near(after.health.ttftMs, 620)
  assert.equal(after.health.ttftSteps, 3)
  near(after.health.avgTtftMs, 620 / 3)
  near(after.health.decodeMs, 1580)
  near(after.health.decodeTokens, 200)
  near(after.health.genTokensPerSec, 200 / 1.58)
  assert.equal(after.health.steps, 4)
  assert.equal(after.health.turns, 4)
  assert.equal(after.health.sessionsRead, 2)
  // totals.turns counts durable turn/end events (one baseline + one live); health.turns
  // counts turns with a closed step, matching DSH's sessionStats projection.
  assert.equal(after.totals.turns, 2)
  assert.equal(after.totals.calls, 4)

  const afterVendor = new Map(after.vendors.map((v) => [v.id, v]))
  near(speedOf(afterVendor.get('workbuddy')), 150 / 0.78)
  near(afterVendor.get('workbuddy').decodeTokens, 150)
  near(afterVendor.get('workbuddy').decodeMs, 780)
  const afterDayWb = after.byDay[0].byVendor.find((v) => v.vendorId === 'workbuddy')
  near(speedOf(afterDayWb), 150 / 0.78)
  const afterDayModel = after.byDay[0].byModel.find((m) => m.modelKey === 'workbuddy/deepseek-v4.1-flash')
  near(speedOf(afterDayModel), 150 / 0.78)
  // qwen4 was not touched by the live update.
  near(speedOf(afterVendor.get('qwen4')), 50 / 0.8)
})
