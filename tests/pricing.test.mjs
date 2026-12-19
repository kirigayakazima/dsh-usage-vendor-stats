import test from 'node:test'
import assert from 'node:assert/strict'
import {
  beijingHour,
  costForHours,
  effectiveRuleFor,
  emptyCost,
  addCosts,
  normalizeOverrides,
  periodFor,
  resetPriceOverride,
  setPriceOverride,
} from '../lib/pricing.js'

const near = (actual, expected, eps = 1e-9) => assert.ok(Math.abs(actual - expected) <= eps, `${actual} ≉ ${expected}`)

function buckets(entries) {
  const hours = new Array(24).fill(null)
  for (const [hour, input, cacheRead, output, cacheWrite = 0] of entries) {
    hours[hour] = { calls: 1, input, cacheRead, cacheWrite, output }
  }
  return hours
}

test('DeepSeek peak calendar: Beijing weekdays 09-12 / 14-18, weekends and holidays off-peak', () => {
  const rule = effectiveRuleFor('workbuddy/deepseek-v4.1-flash', {})
  assert.equal(rule.priceKey, 'builtin:deepseek-v4.1-flash')
  assert.equal(rule.isOverride, false)
  // 2026-12-21 is a Monday; 2026-12-19 Saturday; 2026-10-01 Thursday national holiday.
  for (const hour of [9, 10, 11, 14, 15, 17]) assert.equal(periodFor('2026-12-21', hour, rule), 'peak', 'hour ' + hour)
  for (const hour of [0, 8, 12, 13, 18, 23]) assert.equal(periodFor('2026-12-21', hour, rule), 'offPeak', 'hour ' + hour)
  for (const hour of [9, 10, 11, 14, 15, 17]) {
    assert.equal(periodFor('2026-12-19', hour, rule), 'offPeak', 'Saturday ' + hour)
    assert.equal(periodFor('2026-12-20', hour, rule), 'offPeak', 'Sunday ' + hour)
    assert.equal(periodFor('2026-10-01', hour, rule), 'offPeak', 'holiday ' + hour)
  }
  assert.equal(beijingHour(Date.parse('2026-12-21T01:00:00Z')), 9)
  assert.equal(beijingHour(Date.parse('2026-12-21T15:59:59Z')), 23)
})

test('cost = uncached input × miss + cached input × hit + cache write × write + output × output', () => {
  const ds = effectiveRuleFor('workbuddy-global/deepseek-v4.1-flash-sg', {})
  const peak = costForHours('2026-12-21', buckets([[10, 1_000_000, 1_000_000, 1_000_000, 100_000]]), ds)
  // peak: miss 2 + hit .04 + output 8 + write .2 = 10.24
  near(peak.peak, 10.24)
  assert.equal(peak.offPeak, 0)
  assert.equal(peak.flat, 0)
  near(peak.total, 10.24)

  const off = costForHours('2026-12-21', buckets([[12, 1_000_000, 1_000_000, 1_000_000, 100_000]]), ds)
  // off-peak: miss 1 + hit .02 + output 4 + write .1 = 5.12
  assert.equal(off.peak, 0)
  near(off.offPeak, 5.12)
  near(off.total, 5.12)

  // The same weekday hours are off-peak on Saturday.
  const sat = costForHours('2026-12-19', buckets([[10, 1_000_000, 1_000_000, 1_000_000, 100_000]]), ds)
  assert.equal(sat.peak, 0)
  near(sat.offPeak, 5.12)
})

test('flat market rules: GLM, MiMo and Qwen have no invented peak discount', () => {
  const cases = [
    ['workbuddy/glm-5.4', 8 + 2 + 28],
    ['workbuddy/glm-5.3', 8 + 2 + 28],
    ['workbuddy/glm-5.3-flash', 0.8 + 0.23 + 2.8],
    ['workbuddy/mimo-v2.6-pro', 3 + 0.025 + 6],
    ['qwenwork/qwen3.8-max-preview', 12 + 1.5 + 36],
    ['workbuddy/qwen4-max', 10 + 0.5 + 30],
  ]
  for (const [key, expected] of cases) {
    const rule = effectiveRuleFor(key, {})
    assert.equal(rule.timeOfUse, false, key)
    assert.equal(periodFor('2026-12-21', 10, rule), 'flat', key)
    const cost = costForHours('2026-12-21', buckets([[10, 1_000_000, 1_000_000, 1_000_000]]), rule)
    assert.equal(cost.peak, 0, key)
    assert.equal(cost.offPeak, 0, key)
    near(cost.flat, expected, 1e-6)
    near(cost.total, expected, 1e-6)
    assert.equal(cost.unpricedCalls, 0, key)
  }
  // Qwen explicit cache write is a separate published rate.
  const qwen = effectiveRuleFor('qwenwork/qwen3.8-max-preview', {})
  near(costForHours('2026-12-21', buckets([[10, 0, 0, 0, 1_000_000]]), qwen).total, 15)
})

test('unknown models are unpriced, never guessed as free or a neighbouring model', () => {
  for (const key of ['qwenwork/flash', 'qwenwork/pro', 'somevendor/mystery-model']) {
    const rule = effectiveRuleFor(key, {})
    assert.equal(rule.rates, null)
    const cost = costForHours('2026-12-19', buckets([[10, 1000, 500, 200]]), rule)
    assert.deepEqual(cost, { total: 0, peak: 0, offPeak: 0, flat: 0, unpricedCalls: 1 })
  }
})

test('runtime price overrides recompute historical buckets immediately and are validated', () => {
  let overrides = {}
  const hours = buckets([[10, 1_000_000, 1_000_000, 1_000_000]])
  const before = costForHours('2026-12-21', hours, effectiveRuleFor('workbuddy/deepseek-v4.1-flash', overrides))
  near(before.peak, 10.04)

  // Editing the built-in rule changes every alias sharing it, without touching token buckets.
  const edited = setPriceOverride(overrides, 'builtin:deepseek-v4.1-flash', {
    timeOfUse: true,
    rates: { peak: { cacheHit: 0.1, cacheMiss: 1, output: 2, cacheWrite: 1 }, offPeak: { cacheHit: 0.05, cacheMiss: 0.5, output: 1, cacheWrite: 0.5 } },
  })
  overrides = edited.overrides
  const after = effectiveRuleFor('workbuddy-global/deepseek-v4.1-flash-sg', overrides)
  assert.equal(after.isOverride, true)
  near(costForHours('2026-12-21', hours, after).peak, 3.1)
  near(costForHours('2026-12-21', hours, effectiveRuleFor('workbuddy/deepseek-v4.1-flash', overrides)).peak, 3.1)
  // Other providers' flat rules are unaffected.
  near(costForHours('2026-12-21', hours, effectiveRuleFor('workbuddy/mimo-v2.6-pro', overrides)).flat, 9.025)

  // Reset returns to the built-in price.
  overrides = resetPriceOverride(overrides, 'builtin:deepseek-v4.1-flash')
  near(costForHours('2026-12-21', hours, effectiveRuleFor('workbuddy/deepseek-v4.1-flash', overrides)).peak, 10.04)

  // A previously unpriced model can be priced explicitly; cacheWrite omitted falls back to cacheMiss.
  const custom = setPriceOverride(overrides, 'custom:qwenwork/pro', {
    timeOfUse: false,
    rates: { flat: { cacheHit: 0.1, cacheMiss: 2, output: 4 } },
  })
  overrides = custom.overrides
  const customRule = effectiveRuleFor('qwenwork/pro', overrides)
  assert.equal(customRule.isOverride, true)
  near(costForHours('2026-12-21', buckets([[10, 1_000_000, 1_000_000, 1_000_000, 1_000_000]]), customRule).flat, 2 + 0.1 + 4 + 2)
  overrides = resetPriceOverride(overrides, 'custom:qwenwork/pro')
  assert.equal(effectiveRuleFor('qwenwork/pro', overrides).rates, null)

  for (const bad of [
    null,
    {},
    { timeOfUse: false, rates: { flat: { cacheHit: -1, cacheMiss: 1, output: 1 } } },
    { timeOfUse: false, rates: { flat: { cacheHit: 0, cacheMiss: Infinity, output: 1 } } },
    { timeOfUse: true, rates: { peak: { cacheHit: 0, cacheMiss: 1, output: 1 } } },
    { timeOfUse: false, rates: { flat: { cacheHit: 0, cacheMiss: 1e99, output: 1 } } },
  ]) {
    assert.throws(() => setPriceOverride(overrides, 'custom:x/y', bad))
  }
  assert.throws(() => setPriceOverride(overrides, 'builtin:no-such-rule', { timeOfUse: false, rates: { flat: { cacheHit: 0, cacheMiss: 1, output: 1 } } }))
  assert.throws(() => setPriceOverride(overrides, 'not-a-key', { timeOfUse: false, rates: { flat: { cacheHit: 0, cacheMiss: 1, output: 1 } } }))
})

test('persisted overrides ignore corrupt entries and cost totals aggregate additively', () => {
  const valid = { timeOfUse: false, rates: { flat: { cacheHit: 1, cacheMiss: 2, output: 3, cacheWrite: 0 } } }
  const raw = {
    'custom:qwenwork/flash': valid,
    'custom:__proto__/x': valid,
    'builtin:does-not-exist': valid,
    'weird:key': valid,
    'builtin:glm-5.4': { timeOfUse: false, rates: { flat: { cacheHit: -5, cacheMiss: 1, output: 1 } } },
    '__proto__': valid,
  }
  const normalized = normalizeOverrides(raw)
  assert.deepEqual(Object.keys(normalized), ['custom:qwenwork/flash'])
  const total = emptyCost()
  addCosts(total, costForHours('2026-12-19', buckets([[10, 1000, 2000, 3000]]), effectiveRuleFor('workbuddy/mimo-v2.6-pro', {})))
  addCosts(total, costForHours('2026-12-19', buckets([[10, 1000, 2000, 3000]]), effectiveRuleFor('unknown/model', {})))
  near(total.total, (1000 * 3 + 2000 * 0.025 + 3000 * 6) / 1e6)
  assert.equal(total.unpricedCalls, 1)
})
