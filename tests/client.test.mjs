import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

const near = (actual, expected, eps = 1e-9) => assert.ok(Math.abs(actual - expected) <= eps, `${actual} ≉ ${expected}`)

// The browser half is a window.__ModuleLoader__ factory, not an ES module. Evaluate the
// real file with a tiny loader shim and expose its pure helpers for focused assertions.
function loadClientInternals() {
  const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  const marker = 'return module.exports;'
  assert.ok(source.includes(marker), 'factory return marker moved; update client test harness')
  const instrumented = source.replace(marker, 'Object.assign(module.exports, { __test: { tokSpeed, fmtTokSpeed, fmtCompact, rangeAgg, rankSpeedModels, emptyCost, addCost, fmtCny, fmtCostPart } }); ' + marker)
  let definition = null
  const window = { __ModuleLoader__: { load(value) { definition = value } } }
  runInNewContext(instrumented, { window, console })
  assert.equal(definition.id, 'dsh-usage-vendor-stats')
  const exportsObject = definition.factory((id) => {
    assert.equal(id, 'react')
    return { Component: class Component {} }
  })
  return exportsObject.__test
}

test('client exposes the DSH client module contract', () => {
  const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  assert.match(source, /window\.__ModuleLoader__\.load\(/)
  assert.match(source, /exports\.inject = \['slots', 'std:timer'\]/)
  assert.match(source, /exports\.apply = \(ctx\) =>/)
})

test('tokSpeed: output tokens over decode wall time, never over total wall time', () => {
  const { tokSpeed, fmtTokSpeed } = loadClientInternals()
  assert.equal(tokSpeed(150, 1000), 150)
  assert.equal(tokSpeed(1, 250), 4)
  assert.equal(tokSpeed(0, 500), 0)
  // Missing / zero / invalid timing renders as an em dash, never NaN or Infinity.
  for (const args of [[undefined, undefined], [100, 0], [100, -1], [100, NaN], [NaN, 100], [Infinity, 100], [100, Infinity]]) {
    assert.equal(tokSpeed(args[0], args[1]), null, 'expected null for ' + args.join(', '))
    assert.equal(fmtTokSpeed(args[0], args[1]), '—')
  }
  assert.equal(fmtTokSpeed(134.2916, 1000), '134.3 tok/s')
  assert.equal(fmtTokSpeed(100, 280), '357.1 tok/s')
})

test('rangeAgg keeps day-level decode breakdowns intact for per-vendor/model tok/s', () => {
  const { rangeAgg } = loadClientInternals()
  const today = new Date()
  const key = today.getFullYear() + '-' + String(today.getMonth() + 1).padStart(2, '0') + '-' + String(today.getDate()).padStart(2, '0')
  const stats = {
    totals: { turns: 1, calls: 1, sessions: 1, input: 1, output: 2, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
    byDay: [{
      date: key, turns: 1, calls: 1,
      tokens: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
      cost: { total: 1.25, peak: 0, offPeak: 1.25, flat: 0, unpricedCalls: 0 },
      byVendor: [{ vendorId: 'workbuddy', turns: 0, calls: 1, decodeMs: 500, decodeTokens: 80, cost: { total: 1.25, peak: 0, offPeak: 1.25, flat: 0, unpricedCalls: 0 } }],
      byModel: [{ modelKey: 'workbuddy/deepseek-v4.1-flash', calls: 1, decodeMs: 500, decodeTokens: 80, cost: { total: 1.25, peak: 0, offPeak: 1.25, flat: 0, unpricedCalls: 0 } }],
    }],
  }
  const scoped = rangeAgg(stats, 'today')
  assert.equal(scoped.byDay.length, 1)
  assert.equal(scoped.byDay[0].byVendor[0].decodeTokens, 80)
  assert.equal(scoped.byDay[0].byVendor[0].decodeMs, 500)
  assert.equal(scoped.byDay[0].byModel[0].decodeTokens, 80)
  assert.equal(scoped.totals.cost.total, 1.25)
  assert.equal(scoped.totals.cost.offPeak, 1.25)
  assert.equal(scoped.byDay[0].byVendor[0].cost.total, 1.25)
})

test('model speed ranking sorts by average TTFT ascending or tok/s descending and keeps missing metrics last', () => {
  const { rankSpeedModels } = loadClientInternals()
  const input = [
    { key: 'p/slow-fast', provider: 'p', calls: 10, ttftMs: 900, ttftSteps: 3, decodeTokens: 60, decodeMs: 1000 },
    { key: 'p/fast-slow', provider: 'p', calls: 20, ttftMs: 200, ttftSteps: 2, decodeTokens: 100, decodeMs: 1000 },
    { key: 'p/ttft-only', provider: 'p', calls: 2, ttftMs: 100, ttftSteps: 2, decodeTokens: 0, decodeMs: 0 },
    { key: 'p/speed-only', provider: 'p', calls: 5, ttftMs: 0, ttftSteps: 0, decodeTokens: 400, decodeMs: 1000 },
    { key: 'p/no-data', provider: 'p', calls: 99, ttftMs: 0, ttftSteps: 0, decodeTokens: 0, decodeMs: 0 },
  ]
  const originalOrder = input.map((m) => m.key)
  const byTtft = rankSpeedModels(input, 'ttft')
  assert.deepEqual(Array.from(byTtft, (m) => m.key), ['p/ttft-only', 'p/fast-slow', 'p/slow-fast', 'p/speed-only'])
  near(byTtft[1].avgTtftMs, 100)
  near(byTtft[1].genTokensPerSec, 100)
  assert.equal(byTtft[3].avgTtftMs, null)
  const bySpeed = rankSpeedModels(input, 'speed')
  assert.deepEqual(Array.from(bySpeed, (m) => m.key), ['p/speed-only', 'p/fast-slow', 'p/slow-fast', 'p/ttft-only'])
  near(bySpeed[0].genTokensPerSec, 400)
  assert.equal(bySpeed[3].genTokensPerSec, null)
  // Same speed falls back to call count; no-data rows are never rendered and input is untouched.
  const tied = rankSpeedModels([
    { key: 'p/a', calls: 1, ttftMs: 100, ttftSteps: 1, decodeTokens: 50, decodeMs: 500 },
    { key: 'p/b', calls: 4, ttftMs: 200, ttftSteps: 2, decodeTokens: 100, decodeMs: 1000 },
  ], 'speed')
  assert.deepEqual(Array.from(tied, (m) => m.key), ['p/b', 'p/a'])
  assert.deepEqual(input.map((m) => m.key), originalOrder)
  // Lifetime stats.models already carries precomputed averages from the Host; accept that shape too.
  const legacy = rankSpeedModels([{ key: 'legacy/m', provider: 'legacy', model: 'm', calls: 3, avgTtftMs: 250, genTokensPerSec: 80 }], 'ttft')
  assert.equal(legacy.length, 1)
  assert.equal(legacy[0].genTokensPerSec, 80)
})

test('client bundle carries the new tok/s displays', () => {
  const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  assert.match(source, /生成速度 \(tok\/s\)/)
  assert.match(source, /速度 \(tok\/s\)/)
  assert.match(source, /生成速度\(tok\/s\)/)
  assert.match(source, /class.*uv-tbl-scroll uv-vendor-table/s)
  // Vendor row has the added speed cell between hit rate and cost.
  assert.match(source, /rateOf\(v\.input, v\.cacheRead\)\.toFixed\(1\) \+ '%'\),\s+React\.createElement\('div', \{ className: 'uv-num' \}, fmtTokSpeed\(v\.decodeTokens \|\| 0, v\.decodeMs \|\| 0\)\)/)
})

test('cost helpers aggregate without mutating snapshots and render unpriced rows distinctly', () => {
  const { emptyCost, addCost, fmtCny, fmtCostPart } = loadClientInternals()
  const a = { total: 10.04, peak: 10.04, offPeak: 0, flat: 0, unpricedCalls: 0 }
  const b = { total: 9.025, peak: 0, offPeak: 0, flat: 9.025, unpricedCalls: 0 }
  const sum = emptyCost()
  addCost(sum, a); addCost(sum, b)
  near(sum.total, 19.065)
  assert.equal(sum.peak, 10.04)
  assert.equal(sum.offPeak, 0)
  assert.equal(sum.flat, 9.025)
  assert.equal(sum.unpricedCalls, 0)
  assert.equal(a.total, 10.04)
  assert.equal(fmtCny(0), '¥0.00')
  assert.equal(fmtCny(30.369323), '¥30.37')
  assert.equal(fmtCny(0.00625), '¥0.0063')
  assert.equal(fmtCny(NaN), '—')
  assert.equal(fmtCostPart(a, 'peak'), '¥10.04')
  assert.equal(fmtCostPart({ ...emptyCost(), unpricedCalls: 3 }, 'total'), '—')
  assert.equal(fmtCostPart({ total: 0.2, flat: 0.2, unpricedCalls: 3 }, 'flat'), '¥0.20')
})

test('client carries market-cost cards, per-model breakdown and hot-update editor', () => {
  const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  for (const text of ['市价估算', '高峰时段费用', '闲时时段费用', '标准价费用', '市价估算规则（运行时可改，无需重启）', '保存并立即生效', '恢复默认价', '未定价调用']) {
    assert.ok(source.includes(text), 'missing UI text: ' + text)
  }
  assert.match(source, /fetch\('\/api\/usage-vendor-stats\/prices'/)
  assert.ok(!source.includes('vendorCost('), 'legacy vendor-flat cost should no longer drive the dashboard')
  // Vendor row has peak / off-peak / flat / total market-cost cells after tok/s.
  assert.match(source, /fmtTokSpeed\(v\.decodeTokens \|\| 0, v\.decodeMs \|\| 0\)\),\s+React\.createElement\('div', \{ className: 'uv-num' \}, fmtCostPart\(cost, 'peak'\)\),\s+React\.createElement\('div', \{ className: 'uv-num' \}, fmtCostPart\(cost, 'offPeak'\)\),\s+React\.createElement\('div', \{ className: 'uv-num' \}, fmtCostPart\(cost, 'flat'\)\)/)
})
