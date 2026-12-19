// Market-price estimate for dsh-usage-vendor-stats.
//
// This is a *counterfactual list-price estimate* from the tokens DSH recorded. It is not a
// bill: WorkBuddy / QwenWork / subscriptions may settle in credits or a plan fee instead.
// All prices are CNY per 1,000,000 tokens. Rates are defaults verified on VERIFIED_AT and can
// be overridden at runtime through the Host API without reloading the plugin.

export const PRICE_BOOK_VERSION = 1
export const MARKET_VERIFIED_AT = '2026-12-19'
export const PRICE_CURRENCY = 'CNY'
export const PRICE_UNIT_TOKENS = 1_000_000
export const COST_KEYS = ['total', 'peak', 'offPeak', 'flat', 'unpricedCalls']

const DEEPSEEK_SOURCE = {
  sourceName: 'DeepSeek 官方 API 文档《模型 & 价格》',
  sourceUrl: 'https://api-docs.deepseek.com/zh-cn/quick_start/pricing/',
  verifiedAt: MARKET_VERIFIED_AT,
}
const GLM_SOURCE = {
  sourceName: '智谱 AI 开放文档《API 定价》',
  sourceUrl: 'https://docs.bigmodel.cn/cn/guide/start/pricing',
  verifiedAt: MARKET_VERIFIED_AT,
}
const MIMO_SOURCE = {
  sourceName: '小米 MiMo 开放平台《API 定价》',
  sourceUrl: 'https://mimo.mi.com/docs/zh-CN/price/pay-as-you-go',
  verifiedAt: MARKET_VERIFIED_AT,
}
const QWEN38_SOURCE = {
  sourceName: '阿里云百炼 Qwen3.8-Max 模型价格（隐式缓存命中；显式缓存另计）',
  sourceUrl: 'https://bailian.console.aliyun.com/#/model-market/detail/qwen3.8-max',
  verifiedAt: MARKET_VERIFIED_AT,
}
const QWEN4_SOURCE = {
  sourceName: '阿里云百炼 Qwen4-Max 公开价（国内站按量；隐式缓存命中）',
  sourceUrl: 'https://bailian.console.aliyun.com/cn-beijing/model/market/detail/qwen4-max',
  verifiedAt: MARKET_VERIFIED_AT,
}

// 2026 Chinese public holidays (国务院办公厅国办发明电〔2025〕7号). DeepSeek's peak calendar
// only needs dates that would otherwise be Mon-Fri; weekends are off-peak regardless.
const CN_HOLIDAYS_2026 = new Set([
  // 元旦
  '2026-01-01', '2026-01-02', '2026-01-03',
  // 春节
  '2026-02-15', '2026-02-16', '2026-02-17', '2026-02-18', '2026-02-19', '2026-02-20', '2026-02-21', '2026-02-22', '2026-02-23',
  // 清明节
  '2026-04-04', '2026-04-05', '2026-04-06',
  // 劳动节
  '2026-05-01', '2026-05-02', '2026-05-03', '2026-05-04', '2026-05-05',
  // 端午节
  '2026-06-19', '2026-06-20', '2026-06-21',
  // 中秋节
  '2026-09-25', '2026-09-26', '2026-09-27',
  // 国庆节
  '2026-10-01', '2026-10-02', '2026-10-03', '2026-10-04', '2026-10-05', '2026-10-06', '2026-10-07',
])

const r = (cacheHit, cacheMiss, output, cacheWrite) => ({ cacheHit, cacheMiss, output, cacheWrite })

// Built-in list-price benchmarks. `models` are bare model ids (the part after provider/).
// Keep this list conservative: only models whose public list price was actually checked.
export const BUILTIN_PRICE_RULES = [
  {
    id: 'deepseek-v4.1-flash',
    label: 'DeepSeek V4.1 Flash',
    vendor: 'DeepSeek',
    models: ['deepseek-v4.1-flash', 'deepseek-v4.1-flash-sg', 'deepseek-v4.1-flash-1214', 'deepseek-flash', 'deepseek-v4-flash'],
    timeOfUse: true,
    calendar: 'deepseek-cn',
    rates: {
      peak: r(0.04, 2, 8, 2),
      offPeak: r(0.02, 1, 4, 1),
    },
    ...DEEPSEEK_SOURCE,
  },
  {
    id: 'deepseek-v4-pro',
    label: 'DeepSeek V4 Pro',
    vendor: 'DeepSeek',
    models: ['deepseek-v4-pro', 'deepseek-v4-pro-0813'],
    timeOfUse: true,
    calendar: 'deepseek-cn',
    rates: {
      peak: r(0.3, 9, 27, 9),
      offPeak: r(0.15, 4.5, 13.5, 4.5),
    },
    ...DEEPSEEK_SOURCE,
  },
  {
    id: 'glm-5.4',
    label: 'GLM-5.4',
    vendor: '智谱 AI',
    models: ['glm-5.4'],
    timeOfUse: false,
    rates: { flat: r(2, 8, 28, 0) },
    ...GLM_SOURCE,
  },
  {
    id: 'glm-5.3',
    label: 'GLM-5.3',
    vendor: '智谱 AI',
    models: ['glm-5.3'],
    timeOfUse: false,
    rates: { flat: r(2, 8, 28, 0) },
    ...GLM_SOURCE,
  },
  {
    id: 'glm-5.3-flash',
    label: 'GLM-5.3-Flash',
    vendor: '智谱 AI',
    models: ['glm-5.3-flash'],
    timeOfUse: false,
    rates: { flat: r(0.23, 0.8, 2.8, 0) },
    ...GLM_SOURCE,
  },
  {
    id: 'mimo-v2.6-pro',
    label: 'Xiaomi MiMo-V2.6-Pro',
    vendor: '小米 MiMo',
    models: ['mimo-v2.6-pro'],
    timeOfUse: false,
    rates: { flat: r(0.025, 3, 6, 0) },
    ...MIMO_SOURCE,
  },
  {
    id: 'mimo-v2.6-flash',
    label: 'Xiaomi MiMo-V2.6-Flash',
    vendor: '小米 MiMo',
    models: ['mimo-v2.6-flash'],
    timeOfUse: false,
    rates: { flat: r(0.02, 1, 2, 0) },
    ...MIMO_SOURCE,
  },
  {
    id: 'mimo-v2.6-pro-ultraspeed',
    label: 'Xiaomi MiMo-V2.6-Pro-UltraSpeed',
    vendor: '小米 MiMo',
    models: ['mimo-v2.6-pro-ultraspeed'],
    timeOfUse: false,
    rates: { flat: r(0.25, 30, 60, 0) },
    ...MIMO_SOURCE,
  },
  {
    id: 'qwen3.8-max',
    label: 'Qwen3.8-Max',
    vendor: '阿里云百炼',
    models: ['qwen3.8-max', 'qwen3.8-max-preview'],
    timeOfUse: false,
    // 普通/隐式缓存命中 1.5；显式缓存创建 15。cacheRead 无法区分显式命中 1.0，按隐式价估算。
    rates: { flat: r(1.5, 12, 36, 15) },
    ...QWEN38_SOURCE,
  },
  {
    id: 'qwen4-max',
    label: 'Qwen4-Max',
    vendor: '阿里云百炼',
    models: ['qwen4-max'],
    timeOfUse: false,
    // 国内站隐式缓存命中 0.5 / 输入 10 / 输出 30；未公布的显式写入按普通输入价保守估算。
    rates: { flat: r(0.5, 10, 30, 10) },
    ...QWEN4_SOURCE,
  },
]

const BUILTIN_BY_ID = new Map(BUILTIN_PRICE_RULES.map((rule) => [rule.id, rule]))

function own(obj, key) {
  return obj !== null && obj !== undefined && Object.prototype.hasOwnProperty.call(obj, key)
}

function cloneRates(rates) {
  const out = {}
  for (const period of Object.keys(rates || {})) out[period] = { ...rates[period] }
  return out
}

export function cloneRule(rule) {
  if (!rule) return null
  const out = { ...rule }
  if (rule.rates) out.rates = cloneRates(rule.rates)
  if (Array.isArray(rule.models)) out.models = rule.models.slice()
  return out
}

export function priceKeyForBuiltin(id) {
  return 'builtin:' + id
}

export function customPriceKey(modelKey) {
  return 'custom:' + modelKey
}

/** Beijing is UTC+8 all year (no DST); hour 0..23 in Beijing time. */
export function beijingHour(ms) {
  return new Date(ms + 8 * 3600000).getUTCHours()
}

export function isCnPublicHoliday(dateKey) {
  return CN_HOLIDAYS_2026.has(dateKey)
}

/**
 * Classify one Beijing-local date/hour under a rule.
 * DeepSeek official calendar: Mon-Fri excluding Chinese public holidays, 09:00-12:00 and
 * 14:00-18:00 are peak; all other hours (weekends/holidays included) are off-peak.
 * `flat` means the provider publishes no time-of-use price.
 */
export function periodFor(dateKey, hour, rule) {
  if (!rule || !rule.rates) return null
  if (rule.timeOfUse !== true) return 'flat'
  const parts = String(dateKey).split('-').map(Number)
  const weekday = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2])).getUTCDay()
  const workingWeekday = weekday >= 1 && weekday <= 5 && !isCnPublicHoliday(dateKey)
  const peakHour = (hour >= 9 && hour < 12) || (hour >= 14 && hour < 18)
  return workingWeekday && peakHour ? 'peak' : 'offPeak'
}

export function emptyCost() {
  return { total: 0, peak: 0, offPeak: 0, flat: 0, unpricedCalls: 0 }
}

export function addCosts(target, source) {
  if (!source) return target
  for (const key of COST_KEYS) target[key] = (target[key] || 0) + (typeof source[key] === 'number' && Number.isFinite(source[key]) ? source[key] : 0)
  return target
}

function roundCost(n) {
  return Math.round((n + Number.EPSILON) * 1e6) / 1e6
}

/**
 * Cost of one day's hourly token buckets under the effective rule.
 * `hours` is an Array(24) of { calls, input, cacheRead, cacheWrite, output }.
 * Input is the uncached input bucket (DSH inputTokens); output already includes reasoning.
 */
export function costForHours(dateKey, hours, rule) {
  const out = emptyCost()
  if (!Array.isArray(hours)) return out
  if (!rule || !rule.rates) {
    for (const bucket of hours) if (bucket) out.unpricedCalls += bucket.calls || 0
    return out
  }
  let peak = 0
  let offPeak = 0
  let flat = 0
  for (let hour = 0; hour < hours.length; hour++) {
    const b = hours[hour]
    if (!b) continue
    const period = periodFor(dateKey, hour, rule)
    const rate = rule.rates[period]
    if (!rate) continue
    const cacheWriteRate = typeof rate.cacheWrite === 'number' ? rate.cacheWrite : rate.cacheMiss
    const cost = (
      (b.input || 0) * rate.cacheMiss +
      (b.cacheRead || 0) * rate.cacheHit +
      (b.cacheWrite || 0) * cacheWriteRate +
      (b.output || 0) * rate.output
    ) / PRICE_UNIT_TOKENS
    if (period === 'peak') peak += cost
    else if (period === 'offPeak') offPeak += cost
    else flat += cost
  }
  out.peak = roundCost(peak)
  out.offPeak = roundCost(offPeak)
  out.flat = roundCost(flat)
  out.total = roundCost(peak + offPeak + flat)
  return out
}

function numberField(value, name) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1e7) {
    throw new Error('invalid price field: ' + name)
  }
  return value
}

function normalizeRate(input, label) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) throw new Error('missing rates.' + label)
  const cacheMiss = numberField(input.cacheMiss, label + '.cacheMiss')
  const cacheHit = numberField(input.cacheHit, label + '.cacheHit')
  const output = numberField(input.output, label + '.output')
  const cacheWrite = input.cacheWrite === undefined || input.cacheWrite === null
    ? cacheMiss
    : numberField(input.cacheWrite, label + '.cacheWrite')
  return { cacheHit, cacheMiss, output, cacheWrite }
}

/** Validate an editable override from the API / persisted KV. Throws on malformed input. */
export function normalizePriceOverride(input) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) throw new Error('price override must be an object')
  if (input.timeOfUse === true) {
    return {
      timeOfUse: true,
      rates: {
        peak: normalizeRate(input.rates && input.rates.peak, 'peak'),
        offPeak: normalizeRate(input.rates && input.rates.offPeak, 'offPeak'),
      },
    }
  }
  return { timeOfUse: false, rates: { flat: normalizeRate(input.rates && input.rates.flat, 'flat') } }
}

export function normalizeOverrides(raw) {
  const out = {}
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const key of Object.keys(raw)) {
    if (/(^|[/:])(__proto__|constructor|prototype)([/:]|$)/.test(key)) continue
    if (typeof key !== 'string' || key.length === 0 || key.length > 240) continue
    if (!key.startsWith('builtin:') && !key.startsWith('custom:')) continue
    if (key.startsWith('builtin:') && !BUILTIN_BY_ID.has(key.slice('builtin:'.length))) continue
    try { out[key] = normalizePriceOverride(raw[key]) } catch (err) { /* ignore corrupt persisted override */ }
  }
  return out
}

function builtinForModelId(modelId) {
  const lower = String(modelId || '').toLowerCase()
  return BUILTIN_PRICE_RULES.find((rule) => rule.models.includes(lower)) || null
}

/**
 * Resolve the effective price rule for one recorded model key ("provider/model").
 * Precedence: model-specific custom override > built-in rule (possibly overridden) > unpriced.
 */
export function effectiveRuleFor(modelKey, overrides = {}) {
  const key = String(modelKey)
  const slash = key.indexOf('/')
  const modelId = slash >= 0 ? key.slice(slash + 1) : key
  const customKey = customPriceKey(key)
  if (own(overrides, customKey)) {
    const custom = overrides[customKey]
    return {
      priceKey: customKey,
      modelKey: key,
      label: modelId,
      vendor: '自定义市价',
      currency: PRICE_CURRENCY,
      timeOfUse: custom.timeOfUse,
      calendar: custom.timeOfUse ? 'deepseek-cn' : null,
      rates: cloneRates(custom.rates),
      sourceName: '手动覆盖',
      sourceUrl: '',
      verifiedAt: MARKET_VERIFIED_AT,
      isOverride: true,
      builtinId: null,
    }
  }
  const builtin = builtinForModelId(modelId)
  if (builtin) {
    const priceKey = priceKeyForBuiltin(builtin.id)
    const override = own(overrides, priceKey) ? overrides[priceKey] : null
    const base = cloneRule(builtin)
    return {
      priceKey,
      modelKey: key,
      label: base.label,
      vendor: base.vendor,
      currency: PRICE_CURRENCY,
      timeOfUse: override ? override.timeOfUse : base.timeOfUse,
      calendar: (override ? override.timeOfUse : base.timeOfUse) ? 'deepseek-cn' : null,
      rates: cloneRates(override ? override.rates : base.rates),
      sourceName: base.sourceName,
      sourceUrl: base.sourceUrl,
      verifiedAt: base.verifiedAt,
      isOverride: override !== null,
      builtinId: builtin.id,
    }
  }
  return {
    priceKey: customKey,
    modelKey: key,
    label: modelId,
    vendor: '未定价',
    currency: PRICE_CURRENCY,
    timeOfUse: null,
    calendar: null,
    rates: null,
    sourceName: '尚未配置市价（可手动定价）',
    sourceUrl: '',
    verifiedAt: '',
    isOverride: false,
    builtinId: null,
  }
}

/** Return the editable override for a priceKey after applying it. Throws for unknown builtin keys. */
export function setPriceOverride(overrides, priceKey, input) {
  if (typeof priceKey !== 'string' || priceKey.length === 0 || priceKey.length > 240) throw new Error('invalid priceKey')
  if (priceKey.startsWith('builtin:')) {
    if (!BUILTIN_BY_ID.has(priceKey.slice('builtin:'.length))) throw new Error('unknown builtin price rule')
  } else if (!priceKey.startsWith('custom:') || priceKey.length <= 'custom:'.length) {
    throw new Error('invalid priceKey')
  }
  const normalized = normalizePriceOverride(input)
  const next = { ...overrides, [priceKey]: normalized }
  return { overrides: next, priceKey, override: normalized }
}

export function resetPriceOverride(overrides, priceKey) {
  const next = { ...overrides }
  delete next[priceKey]
  return next
}
