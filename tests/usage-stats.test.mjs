import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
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

function msg(time, { provider, model, outputTokens, inputTokens = 0, cacheReadTokens = 0, cacheWriteTokens = 0, stream = [] }) {
  return {
    turn: 1,
    step: 1,
    usage: { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens },
    stream,
    message: {
      role: 'assistant',
      content: [],
      source: { kind: 'model', provider, model },
    },
  }
}

function createHarness(sessions, options = {}) {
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
      if (key === 'storage') return options.storage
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

  async function request(method, path, bodyObject) {
    const route = routes.get(path)
    assert.ok(route, 'missing route ' + path)
    let body = ''
    let finish
    const finished = new Promise((resolve) => { finish = resolve })
    const res = {
      statusCode: 0,
      setHeader() {},
      end(chunk) { body += chunk === undefined ? '' : chunk; finish() },
    }
    const req = new EventEmitter()
    req.method = method
    const handlerResult = route.handler(req, res)
    if (method === 'POST') {
      // The async handler awaits priceReady before readBody attaches its listeners.
      await new Promise((resolve) => setImmediate(resolve))
      const raw = JSON.stringify(bodyObject === undefined ? {} : bodyObject)
      req.emit('data', Buffer.from(raw))
      req.emit('end')
    }
    await handlerResult
    await finished
    return { statusCode: res.statusCode, body: body === '' ? null : JSON.parse(body) }
  }

  function finish(payload) {
    const fns = listeners.get('agent/request-finish') || []
    let nextCalls = 0
    let result
    for (const fn of fns) result = fn(payload, () => { nextCalls += 1; return 'next-result' })
    return { result, nextCalls }
  }

  return { snapshot, waitFor, emit, request, finish }
}

function createFakeStorage() {
  const units = new Map()
  const storage = {
    backend: {
      get(name) {
        if (name !== 'json') return undefined
        return {
          kv: {
            async open(definition) {
              if (!units.has(definition.name)) units.set(definition.name, {})
              return {
                async loadAll() { return { global: structuredClone(units.get(definition.name)) } },
                async setGlobal(value) { units.set(definition.name, structuredClone(value)) },
                async close() {},
              }
            },
          },
        }
      },
    },
  }
  return { storage, units }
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
  // Per-model TTFT samples back the sortable speed ranking; missing tokens yield no speed.
  near(wb.avgTtftMs, 320)
  near(wb.genTokensPerSec, 100 / 0.28)
  assert.equal(wb.ttftSteps, 1)
  const qwenModel = snap.models.find((m) => m.key === 'qwen4/Qwen-test')
  near(qwenModel.avgTtftMs, 200)
  near(qwenModel.genTokensPerSec, 50 / 0.8)
  const mysteryModel = snap.models.find((m) => m.key === 'other/mystery')
  assert.equal(mysteryModel.avgTtftMs, null)
  assert.equal(mysteryModel.genTokensPerSec, null)

  // Per-day attribution is what powers the range-scoped vendor/model tok/s columns.
  assert.equal(snap.byDay.length, 1)
  const day = snap.byDay[0]
  const dayWb = day.byVendor.find((v) => v.vendorId === 'workbuddy')
  near(speedOf(dayWb), 100 / 0.28)
  near(dayWb.decodeMs, 280)
  const dayModel = day.byModel.find((m) => m.modelKey === 'workbuddy/deepseek-v4.1-flash')
  near(speedOf(dayModel), 100 / 0.28)
  near(dayModel.ttftMs, 320)
  assert.equal(dayModel.ttftSteps, 1)
  const dayQwenModel = day.byModel.find((m) => m.modelKey === 'qwen4/Qwen-test')
  near(dayQwenModel.ttftMs, 200)
  assert.equal(dayQwenModel.ttftSteps, 1)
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
  const afterWbModel = after.models.find((m) => m.key === 'workbuddy/deepseek-v4.1-flash')
  assert.equal(afterWbModel.ttftSteps, 2)
  near(afterWbModel.avgTtftMs, (320 + 100) / 2)
  near(afterWbModel.genTokensPerSec, 150 / 0.78)
  near(afterDayModel.ttftMs, 420)
  assert.equal(afterDayModel.ttftSteps, 2)
  near(afterDayModel.ttftMs / afterDayModel.ttftSteps, 210)
  // qwen4 was not touched by the live update.
  near(speedOf(afterVendor.get('qwen4')), 50 / 0.8)
})

test('market-cost estimate: per-model rates, peak/off-peak buckets, unpriced calls and hot overrides', async () => {
  // Monday 2026-12-21 in Beijing: 10:00 is peak, 12:00 is off-peak. 2026-12-19 (test run day) is Saturday.
  const peakAt = Date.parse('2026-12-21T02:00:00Z')
  const offAt = Date.parse('2026-12-21T04:00:00Z')
  const events = [
    ev(1, 'assistant/message', peakAt, msg(peakAt, { provider: 'workbuddy', model: 'deepseek-v4.1-flash', inputTokens: 1_000_000, cacheReadTokens: 1_000_000, outputTokens: 1_000_000 })),
    ev(2, 'assistant/message', offAt, msg(offAt, { provider: 'workbuddy', model: 'deepseek-v4.1-flash', inputTokens: 1_000_000, cacheReadTokens: 1_000_000, outputTokens: 1_000_000 })),
    ev(3, 'assistant/message', peakAt + 1000, msg(peakAt + 1000, { provider: 'workbuddy', model: 'glm-5.4', inputTokens: 1_000_000, cacheReadTokens: 1_000_000, outputTokens: 1_000_000 })),
    ev(4, 'assistant/message', peakAt + 2000, msg(peakAt + 2000, { provider: 'workbuddy', model: 'mimo-v2.6-pro', inputTokens: 1_000_000, cacheReadTokens: 1_000_000, outputTokens: 1_000_000 })),
    ev(5, 'assistant/message', peakAt + 3000, msg(peakAt + 3000, { provider: 'qwenwork', model: 'qwen3.8-max-preview', inputTokens: 1_000_000, cacheReadTokens: 1_000_000, outputTokens: 1_000_000 })),
    ev(6, 'assistant/message', peakAt + 4000, msg(peakAt + 4000, { provider: 'qwenwork', model: 'flash', inputTokens: 1000, cacheReadTokens: 2000, outputTokens: 3000 })),
  ]
  const h = createHarness(new Map([['cost-test', { events }]]))
  const baseline = await h.waitFor((s) => s.scan.done && s.totals.calls === 6, 'cost baseline')

  assert.equal(baseline.pricing.loaded, true)
  assert.equal(baseline.pricing.currency, 'CNY')
  assert.equal(baseline.pricing.verifiedAt, '2026-12-19')
  assert.equal(baseline.pricing.rules['workbuddy/deepseek-v4.1-flash'].priceKey, 'builtin:deepseek-v4.1-flash')
  assert.equal(baseline.pricing.rules['workbuddy/deepseek-v4.1-flash'].isOverride, false)
  assert.equal(baseline.pricing.rules['qwenwork/flash'].rates, null)

  const day = baseline.byDay.find((d) => d.date === '2026-12-21')
  assert.ok(day, 'Monday bucket present')
  const modelOf = (key) => day.byModel.find((m) => m.modelKey === key)
  const vendorOf = (id) => day.byVendor.find((v) => v.vendorId === id)
  near(modelOf('workbuddy/deepseek-v4.1-flash').cost.peak, 10.04)
  near(modelOf('workbuddy/deepseek-v4.1-flash').cost.offPeak, 5.02)
  near(modelOf('workbuddy/deepseek-v4.1-flash').cost.total, 15.06)
  near(modelOf('workbuddy/glm-5.4').cost.flat, 38)
  near(modelOf('workbuddy/mimo-v2.6-pro').cost.flat, 9.025)
  near(modelOf('qwenwork/qwen3.8-max-preview').cost.flat, 49.5)
  assert.equal(modelOf('workbuddy/glm-5.4').cost.peak, 0, 'flat vendors are not artificially split into DeepSeek peak hours')
  assert.equal(modelOf('qwenwork/flash').cost.total, 0)
  assert.equal(modelOf('qwenwork/flash').cost.unpricedCalls, 1)

  near(vendorOf('workbuddy').cost.total, 62.085)
  near(vendorOf('workbuddy').cost.peak, 10.04)
  near(vendorOf('workbuddy').cost.offPeak, 5.02)
  near(vendorOf('workbuddy').cost.flat, 47.025)
  near(vendorOf('qwenwork').cost.total, 49.5)
  assert.equal(vendorOf('qwenwork').cost.unpricedCalls, 1)
  near(day.cost.total, 111.585)
  near(baseline.totals.cost.total, 111.585)
  assert.equal(baseline.totals.cost.unpricedCalls, 1)

  // Hot edit a built-in rule: response snapshot is already recalculated, without rescanning or restart.
  const edited = await h.request('POST', '/api/usage-vendor-stats/prices', {
    priceKey: 'builtin:deepseek-v4.1-flash',
    price: {
      timeOfUse: true,
      rates: { peak: { cacheHit: 0.1, cacheMiss: 1, output: 2, cacheWrite: 1 }, offPeak: { cacheHit: 0.05, cacheMiss: 0.5, output: 1, cacheWrite: 0.5 } },
    },
  })
  assert.equal(edited.statusCode, 200)
  assert.equal(edited.body.ok, true)
  assert.equal(typeof edited.body.updatedAt, 'number')
  const afterEdit = edited.body.snapshot
  assert.equal(afterEdit.pricing.rules['workbuddy/deepseek-v4.1-flash'].isOverride, true)
  const editedDay = afterEdit.byDay.find((d) => d.date === '2026-12-21')
  const editedModel = editedDay.byModel.find((m) => m.modelKey === 'workbuddy/deepseek-v4.1-flash')
  near(editedModel.cost.peak, 3.1)
  near(editedModel.cost.offPeak, 1.55)
  near(editedModel.cost.total, 4.65)
  // Only the DeepSeek estimate changed; GLM/MiMo/Qwen and raw token counts did not.
  near(editedDay.byModel.find((m) => m.modelKey === 'workbuddy/glm-5.4').cost.flat, 38)
  near(editedDay.cost.total, 101.175)
  assert.equal(editedModel.input, 2_000_000)
  // GET after POST sees the same hot state (this is what the 20-second poller receives).
  const polled = await h.request('GET', '/api/usage-vendor-stats')
  assert.equal(polled.statusCode, 200)
  near(polled.body.byDay.find((d) => d.date === '2026-12-21').cost.total, 101.175)

  // Price a previously unknown model, then reset it back to unpriced.
  const custom = await h.request('POST', '/api/usage-vendor-stats/prices', {
    priceKey: 'custom:qwenwork/flash',
    price: { timeOfUse: false, rates: { flat: { cacheHit: 0.1, cacheMiss: 2, output: 4, cacheWrite: 2 } } },
  })
  assert.equal(custom.body.ok, true)
  const customDay = custom.body.snapshot.byDay.find((d) => d.date === '2026-12-21')
  near(customDay.byModel.find((m) => m.modelKey === 'qwenwork/flash').cost.flat, 0.0142)
  assert.equal(customDay.cost.unpricedCalls, 0)
  near(customDay.cost.total, 101.1892)
  assert.equal(custom.body.snapshot.pricing.rules['qwenwork/flash'].isOverride, true)

  const reset = await h.request('POST', '/api/usage-vendor-stats/prices', { priceKey: 'custom:qwenwork/flash', reset: true })
  assert.equal(reset.body.ok, true)
  assert.equal(reset.body.snapshot.pricing.rules['qwenwork/flash'].rates, null)
  assert.equal(reset.body.snapshot.byDay.find((d) => d.date === '2026-12-21').cost.unpricedCalls, 1)

  const resetBuiltin = await h.request('POST', '/api/usage-vendor-stats/prices', { priceKey: 'builtin:deepseek-v4.1-flash', reset: true })
  assert.equal(resetBuiltin.body.ok, true)
  near(resetBuiltin.body.snapshot.byDay.find((d) => d.date === '2026-12-21').cost.total, 111.585)

  // Malformed prices are rejected and leave the active estimate untouched.
  for (const bad of [
    { priceKey: 'custom:qwenwork/flash', price: { timeOfUse: false, rates: { flat: { cacheHit: -1, cacheMiss: 1, output: 1 } } } },
    { priceKey: 'builtin:not-a-real-rule', price: { timeOfUse: false, rates: { flat: { cacheHit: 0, cacheMiss: 1, output: 1 } } } },
    { priceKey: 'oops', reset: true },
  ]) {
    const response = await h.request('POST', '/api/usage-vendor-stats/prices', bad)
    assert.equal(response.statusCode, 400, JSON.stringify(bad))
    assert.equal(response.body.ok, false)
  }
  const afterBad = await h.request('GET', '/api/usage-vendor-stats')
  near(afterBad.body.byDay.find((d) => d.date === '2026-12-21').cost.total, 111.585)
})

test('runtime price overrides persist in KV and are active on the next Host start', async () => {
  const fake = createFakeStorage()
  const peakAt = Date.parse('2026-12-21T02:00:00Z')
  const events = [ev(1, 'assistant/message', peakAt, msg(peakAt, { provider: 'workbuddy', model: 'mimo-v2.6-pro', inputTokens: 1_000_000, cacheReadTokens: 1_000_000, outputTokens: 1_000_000 }))]
  async function ready(harness) {
    for (let i = 0; i < 200; i++) {
      const response = await harness.request('GET', '/api/usage-vendor-stats')
      if (response.statusCode === 200 && response.body.scan.done && response.body.totals.calls === 1) return response.body
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    assert.fail('Host did not finish baseline')
  }
  const first = createHarness(new Map([['persist-1', { events: events.slice() }]]), { storage: fake.storage })
  const before = await ready(first)
  near(before.byDay[0].byModel[0].cost.flat, 9.025)
  const saved = await first.request('POST', '/api/usage-vendor-stats/prices', {
    priceKey: 'builtin:mimo-v2.6-pro',
    price: { timeOfUse: false, rates: { flat: { cacheHit: 0.5, cacheMiss: 1, output: 2, cacheWrite: 0 } } },
  })
  assert.equal(saved.body.ok, true)
  near(saved.body.snapshot.byDay[0].cost.total, 3.5)
  const stored = fake.units.get('usage_vendor_stats_prices')
  assert.equal(stored.version, 1)
  assert.equal(stored.updatedAt, saved.body.updatedAt)
  assert.equal(stored.overrides['builtin:mimo-v2.6-pro'].rates.flat.output, 2)

  // A fresh Host instance (restart simulation) reads the override before serving the snapshot.
  const second = createHarness(new Map([['persist-2', { events: events.slice() }]]), { storage: fake.storage })
  const restored = await ready(second)
  assert.equal(restored.pricing.rules['workbuddy/mimo-v2.6-pro'].isOverride, true)
  near(restored.byDay[0].byModel[0].cost.flat, 3.5)
})

test('agent/request-finish counts only failed attempts and reads the provider from config', async () => {
  const h = createHarness(new Map())
  // Success must pass through without inflating the error counters.
  const ok = h.finish({ reason: { kind: 'success' }, config: { provider: 'workbuddy' } })
  assert.equal(ok.result, 'next-result')
  assert.equal(ok.nextCalls, 1)
  assert.equal(h.snapshot().health.errors, 0)

  const failed = h.finish({ reason: { kind: 'error', failure: { code: 'RATE_LIMIT' } }, config: { provider: 'workbuddy' } })
  assert.equal(failed.result, 'next-result')
  assert.equal(failed.nextCalls, 1)
  h.finish({ reason: { kind: 'aborted' }, config: { provider: 'deepseek' } })
  const health = h.snapshot().health
  assert.equal(health.errors, 2)
  assert.deepEqual(health.errorsByVendor, [{ vendorId: 'workbuddy', errors: 1 }, { vendorId: 'deepseek', errors: 1 }])
})
