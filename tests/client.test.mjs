import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

// The browser half is a window.__ModuleLoader__ factory, not an ES module. Evaluate the
// real file with a tiny loader shim and expose its pure helpers for focused assertions.
function loadClientInternals() {
  const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  const marker = 'return module.exports;'
  assert.ok(source.includes(marker), 'factory return marker moved; update client test harness')
  const instrumented = source.replace(marker, 'Object.assign(module.exports, { __test: { tokSpeed, fmtTokSpeed, fmtCompact, rangeAgg } }); ' + marker)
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
  assert.match(source, /exports\.inject = \['timer'\]/)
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
      byVendor: [{ vendorId: 'workbuddy', turns: 0, calls: 1, decodeMs: 500, decodeTokens: 80 }],
      byModel: [{ modelKey: 'workbuddy/deepseek-v4.1-flash', calls: 1, decodeMs: 500, decodeTokens: 80 }],
    }],
  }
  const scoped = rangeAgg(stats, 'today')
  assert.equal(scoped.byDay.length, 1)
  assert.equal(scoped.byDay[0].byVendor[0].decodeTokens, 80)
  assert.equal(scoped.byDay[0].byVendor[0].decodeMs, 500)
  assert.equal(scoped.byDay[0].byModel[0].decodeTokens, 80)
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
