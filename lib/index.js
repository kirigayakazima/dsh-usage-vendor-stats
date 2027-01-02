// dsh-usage-vendor-stats plugin - Host half
// Aggregates API usage by vendor (provider) x KPI (tokens / cache hits / output / reasoning / turns / calls).
// Supports both subscription and official-API vendor types; provides daily / monthly / model aggregation served via webServer routes.
import {
  MARKET_VERIFIED_AT,
  PRICE_BOOK_VERSION,
  PRICE_CURRENCY,
  addCosts,
  beijingHour,
  cloneRule,
  costForHours,
  effectiveRuleFor,
  emptyCost,
  normalizeOverrides,
  resetPriceOverride,
  setPriceOverride,
} from './pricing.js'

const name = 'dsh-usage-vendor-stats'
const inject = ['sessionQuery', 'workspaceRegistry', 'std:timer']

function sendJson(res, code, value) {
  res.statusCode = code
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(JSON.stringify(value))
}

function readBody(req, maxBytes) {
  return new Promise((resolve) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size <= maxBytes) chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', () => resolve(''))
  })
}

function apply(ctx) {
  const storage = ctx.get('storage')
  const webServer = ctx.get('webServer')

  // ---------- owned aggregation state ----------
  // vendorId -> vendor meta + lifetime totals
  const vendors = new Map()
  // modelKey 'provider/model' -> lifetime totals
  const models = new Map()
  // date 'YYYY-MM-DD' -> DayAgg
  const byDay = new Map()
  // hourKey 'YYYY-MM-DD|HH' -> HourAgg { calls, tokens }
  const byHour = new Map()
  // sessionId -> last consumed event seq
  const sessionSeq = new Map()
  const sessionCount = new Set()
  const chains = new Map()
  const scan = { started: false, done: false, scanned: 0, total: 0, failed: 0 }
  // Global turn counter (turn/end has no vendor attribution; accumulated separately)
  let turnTotal = 0
  // vendorId -> { alias, type: 'subscription' | 'api' | 'unknown' }
  const vendorMeta = {}
  let kvUnit = null
  let metaWriteChain = Promise.resolve()
  // ---- health / performance aggregation ----
  // provider -> error count (from failed agent/request-finish events)
  const errors = new Map()
  let errorTotal = 0
  // peak context: max (inputTokens + cacheReadTokens) across all assistant/message calls
  let peakContext = 0
  // ---- compatibility note (DSH 0.3+) ----
  // These figures used to be copied from ctx.sessionProjections.restore(). That API is gone
  // in DSH 0.3, which left TTFT / generation-speed / wall-time cards permanently empty.
  // Fold the durable events here instead, using the same boundaries as DSH's own
  // `sessionStats` unit: step/start -> first token -> assistant/message -> tool pairs.
  const perf = { llmMs: 0, toolMs: 0, ttftMs: 0, ttftSteps: 0, decodeMs: 0, decodeTokens: 0, steps: 0, turns: 0, sessionsRead: 0 }
  const perfSessions = new Set()
  // sessionId -> { openStep, lastTurn, pendingCalls } for the incremental perf fold
  const perfStates = new Map()
  const TRACKED_EVENT_TYPES = new Set([
    'step/start',
    'step/end',
    'assistant/attempt',
    'assistant/message',
    'tool/call',
    'tool/result',
    'turn/end',
  ])
  // ---- market-price estimate (list-price equivalent, NOT actual credit/plan billing) ----
  // Runtime overrides keyed by priceKey ('builtin:<id>' or 'custom:<provider/model>').
  // They live in KV and are read on every snapshot, so price edits apply without a restart.
  let priceOverrides = {}
  let priceUpdatedAt = null
  let priceLoaded = false
  let priceKvUnit = null
  let priceWriteChain = Promise.resolve()
  // date -> modelKey -> Array(24) of { calls, input, cacheRead, cacheWrite, output }
  // Raw hourly token buckets let a new price/schedule recompute all past estimates immediately.
  const costLedger = new Map()

  const DAY_MS = 86400000
  const WEEKS = 53

  function dayKey(ms) {
    const d = new Date(ms)
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0')
  }
  function monthKey(dateStr) {
    return typeof dateStr === 'string' && dateStr.length >= 7 ? dateStr.slice(0, 7) : dateStr
  }
  function cutoffKey() {
    return dayKey(Date.now() - WEEKS * 7 * DAY_MS)
  }
  function num(v) {
    return typeof v === 'number' && Number.isFinite(v) ? v : 0
  }
  // Vendor spelling normalization: merge historical misspellings into the canonical name
  const VENDOR_ALIASES = {
    huosahn: 'huoshan',
    huooshan: 'huoshan',
    huoshann: 'huoshan',
    deepseek: 'deepseek-official',
    deepseek_api: 'deepseek-official',
  }
  function normalizeVendor(id) {
    if (typeof id !== 'string') return 'unknown'
    const lower = id.toLowerCase()
    const mapped = VENDOR_ALIASES[lower]
    return mapped || id
  }
  function emptyTokens() {
    return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 }
  }
  function emptyVendorTotals() {
    // decodeMs / decodeTokens feed the per-vendor and per-model tok/s display.
    return { turns: 0, calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, decodeMs: 0, decodeTokens: 0 }
  }
  function ensureVendor(vendorId) {
    let v = vendors.get(vendorId)
    if (v === undefined) {
      v = Object.assign({ id: vendorId, ...emptyVendorTotals() }, { modelKeys: new Set() })
      vendors.set(vendorId, v)
    }
    return v
  }
  function ensureModel(modelKey) {
    let m = models.get(modelKey)
    if (m === undefined) {
      const slash = modelKey.indexOf('/')
      m = Object.assign({
        key: modelKey,
        provider: slash >= 0 ? modelKey.slice(0, slash) : 'unknown',
        model: slash >= 0 ? modelKey.slice(slash + 1) : modelKey,
        ...emptyVendorTotals(),
        // Per-model TTFT samples power the sortable model speed ranking.
        ttftMs: 0,
        ttftSteps: 0,
      })
      models.set(modelKey, m)
    }
    return m
  }
  function ensureDay(date) {
    let day = byDay.get(date)
    if (day === undefined) {
      day = { date, turns: 0, calls: 0, tokens: emptyTokens(), byVendor: new Map(), byModel: new Map() }
      byDay.set(date, day)
    }
    return day
  }
  function ensureDayVendor(day, vendorId) {
    let v = day.byVendor.get(vendorId)
    if (v === undefined) {
      v = { vendorId, ...emptyVendorTotals() }
      day.byVendor.set(vendorId, v)
    }
    return v
  }
  function ensureDayModel(day, modelKey) {
    let m = day.byModel.get(modelKey)
    if (m === undefined) {
      m = { modelKey, ...emptyVendorTotals(), ttftMs: 0, ttftSteps: 0 }
      day.byModel.set(modelKey, m)
    }
    return m
  }
  function hourKey(ms) {
    const d = new Date(ms)
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0') + '|' + String(d.getHours()).padStart(2, '0')
  }
  function ensureHour(key) {
    let h = byHour.get(key)
    if (h === undefined) {
      h = { key, calls: 0, tokens: emptyTokens() }
      byHour.set(key, h)
    }
    return h
  }

  function addUsage(vendorId, modelKey, time, usage, isTurnEnd) {
    const input = num(usage && usage.inputTokens)
    const output = num(usage && usage.outputTokens)
    const cacheRead = num(usage && usage.cacheReadTokens)
    const cacheWrite = num(usage && usage.cacheWriteTokens)
    const reasoning = num(usage && usage.reasoningTokens)
    const hasUsage = input + output + cacheRead + cacheWrite + reasoning > 0

    // track peak context (total input = uncached input + cache read)
    const ctxTokens = input + cacheRead
    if (ctxTokens > peakContext) peakContext = ctxTokens

    // lifetime vendor
    const v = ensureVendor(vendorId)
    if (hasUsage) v.calls += 1
    if (isTurnEnd) v.turns += 1
    v.input += input
    v.output += output
    v.cacheRead += cacheRead
    v.cacheWrite += cacheWrite
    v.reasoning += reasoning

    // lifetime model
    const m = ensureModel(modelKey)
    if (hasUsage) m.calls += 1
    if (isTurnEnd) m.turns += 1
    m.input += input
    m.output += output
    m.cacheRead += cacheRead
    m.cacheWrite += cacheWrite
    m.reasoning += reasoning
    v.modelKeys.add(modelKey)

    const date = dayKey(time)
    if (date < cutoffKey()) return
    const day = ensureDay(date)
    if (hasUsage) day.calls += 1
    if (isTurnEnd) day.turns += 1
    day.tokens.input += input
    day.tokens.output += output
    day.tokens.cacheRead += cacheRead
    day.tokens.cacheWrite += cacheWrite
    day.tokens.reasoning += reasoning

    const dv = ensureDayVendor(day, vendorId)
    if (hasUsage) dv.calls += 1
    if (isTurnEnd) dv.turns += 1
    dv.input += input
    dv.output += output
    dv.cacheRead += cacheRead
    dv.cacheWrite += cacheWrite
    dv.reasoning += reasoning

    const dm = ensureDayModel(day, modelKey)
    if (hasUsage) dm.calls += 1
    if (isTurnEnd) dm.turns += 1
    dm.input += input
    dm.output += output
    dm.cacheRead += cacheRead
    dm.cacheWrite += cacheWrite
    dm.reasoning += reasoning

    // Raw hourly buckets for list-price estimation. Keep every token class separate so
    // cache-hit, cache-miss and output prices can be edited later without rescanning logs.
    if (hasUsage) {
      let modelsOfDay = costLedger.get(date)
      if (modelsOfDay === undefined) {
        modelsOfDay = new Map()
        costLedger.set(date, modelsOfDay)
      }
      let hours = modelsOfDay.get(modelKey)
      if (hours === undefined) {
        hours = new Array(24).fill(null)
        modelsOfDay.set(modelKey, hours)
      }
      const bh = beijingHour(time)
      let bucket = hours[bh]
      if (bucket === null) {
        bucket = { calls: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0 }
        hours[bh] = bucket
      }
      bucket.calls += 1
      bucket.input += input
      bucket.cacheRead += cacheRead
      bucket.cacheWrite += cacheWrite
      bucket.output += output
    }

    // Hourly bucket (only for hours with calls; feeds the "today by hour" trend)
    if (hasUsage) {
      const hk = hourKey(time)
      const h = ensureHour(hk)
      h.calls += 1
      h.tokens.input += input
      h.tokens.output += output
      h.tokens.cacheRead += cacheRead
      h.tokens.cacheWrite += cacheWrite
      h.tokens.reasoning += reasoning
    }
  }

  // Read provider / model / usage from assistant/message events
  function sourceOf(eventData) {
    if (eventData === null || eventData === undefined || typeof eventData !== 'object') return null
    const message = eventData.message
    if (message === null || message === undefined || typeof message !== 'object') return null
    const source = message.source
    if (source === null || source === undefined || typeof source !== 'object') return null
    return source
  }
  // ---- local sessionStats-compatible performance fold ----
  function perfStateOf(sid) {
    let state = perfStates.get(sid)
    if (state === undefined) {
      state = { openStep: null, lastTurn: null, pendingCalls: new Map() }
      perfStates.set(sid, state)
    }
    return state
  }
  // DSH's isTokenDelta: a non-empty text/reasoning/tool-argument fragment (or a tool name).
  function isTokenChunk(chunk) {
    if (chunk === null || chunk === undefined || typeof chunk !== 'object') return false
    if (chunk.type === 'text-delta' || chunk.type === 'reasoning-delta') return typeof chunk.text === 'string' && chunk.text !== ''
    if (chunk.type === 'tool-call-delta') {
      return (typeof chunk.argumentsDelta === 'string' && chunk.argumentsDelta !== '') || chunk.name !== undefined
    }
    return false
  }
  // Packed runs store the first member time and gaps between later members.
  function runFirstTokenTime(run) {
    if (run === null || run === undefined || typeof run !== 'object') return null
    if (run.type === 'tool-call-chunks' && run.name !== undefined) {
      return typeof run.time0 === 'number' && Number.isFinite(run.time0) ? run.time0 : null
    }
    let fragments = null
    if (run.type === 'tool-call-chunks') fragments = run.args
    else if (run.type === 'text-chunks' || run.type === 'reasoning-chunks') fragments = run.texts
    if (!Array.isArray(fragments) || typeof run.time0 !== 'number' || !Number.isFinite(run.time0)) return null
    let at = run.time0
    for (let i = 0; i < fragments.length; i++) {
      if (i > 0) {
        const gap = Array.isArray(run.dt) ? run.dt[i - 1] : undefined
        if (typeof gap !== 'number' || !Number.isFinite(gap)) return null
        at += gap
      }
      if (typeof fragments[i] === 'string' && fragments[i] !== '') return at
    }
    return null
  }
  function firstTokenTimeOfStream(stream) {
    if (!Array.isArray(stream)) return null
    for (const record of stream) {
      if (record === null || record === undefined || typeof record !== 'object') continue
      if (record.type === 'chunk') {
        if (isTokenChunk(record.chunk) && typeof record.time === 'number' && Number.isFinite(record.time)) return record.time
      } else {
        const at = runFirstTokenTime(record)
        if (at !== null) return at
      }
    }
    return null
  }
  function outputTokensOf(usage) {
    if (usage === null || usage === undefined || typeof usage !== 'object') return null
    const value = usage.outputTokens
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
  }
  function addDecodePerf(target, decodeMs, decodeTokens) {
    target.decodeMs += decodeMs
    target.decodeTokens += decodeTokens
  }
  // Pure-event fold matching @deepseek-ai/dsh-session-stats (stateVersion 1):
  //  - model wall time: step/start -> assistant/message
  //  - TTFT: step/start -> first token (kept across an in-step retry)
  //  - decode: first token -> assistant/message, output tokens from the settled usage
  //  - tool pairs: tool/call -> matching tool/result
  // Decode totals are also attributed to vendor/model/day, which feeds the tok/s breakdown.
  function foldPerfEvent(sid, time, type, data) {
    if (typeof time !== 'number' || !Number.isFinite(time)) return
    const state = perfStateOf(sid)
    if (type === 'step/start') {
      if (data === null || data === undefined) return
      state.openStep = { turn: data.turn, step: data.step, startTime: time, firstTokenTime: null }
      return
    }
    if (type === 'assistant/attempt') {
      const open = state.openStep
      if (open === null || data === null || data === undefined || open.turn !== data.turn || open.step !== data.step) return
      if (open.firstTokenTime !== null) return
      const first = firstTokenTimeOfStream(data.stream)
      if (first !== null) state.openStep = Object.assign({}, open, { firstTokenTime: first })
      return
    }
    if (type === 'assistant/message') {
      const open = state.openStep
      if (open === null || data === null || data === undefined || open.turn !== data.turn || open.step !== data.step) return
      let first = open.firstTokenTime
      if (first === null) first = firstTokenTimeOfStream(data.stream)
      const start = open.startTime
      perf.llmMs += Math.max(0, time - start)
      state.openStep = null
      if (first === null) return
      const ttftDelta = Math.max(0, first - start)
      perf.ttftMs += ttftDelta
      perf.ttftSteps += 1
      const source = sourceOf(data)
      const rawProvider = source && typeof source.provider === 'string' && source.provider !== '' ? source.provider : 'unknown'
      const provider = normalizeVendor(rawProvider)
      const model = source && typeof source.model === 'string' && source.model !== '' ? source.model : 'unknown'
      const modelKey = provider + '/' + model
      const v = ensureVendor(provider)
      const m = ensureModel(modelKey)
      v.modelKeys.add(modelKey)
      m.ttftMs += ttftDelta
      m.ttftSteps += 1
      const date = dayKey(time)
      let dayModel = null
      if (date >= cutoffKey()) {
        const day = ensureDay(date)
        dayModel = ensureDayModel(day, modelKey)
        dayModel.ttftMs += ttftDelta
        dayModel.ttftSteps += 1
      }
      const outputTokens = outputTokensOf(data.usage)
      if (outputTokens === null) return
      const decodeMs = Math.max(0, time - first)
      perf.decodeMs += decodeMs
      perf.decodeTokens += outputTokens
      addDecodePerf(v, decodeMs, outputTokens)
      addDecodePerf(m, decodeMs, outputTokens)
      if (dayModel !== null) {
        const day = ensureDay(date)
        addDecodePerf(ensureDayVendor(day, provider), decodeMs, outputTokens)
        addDecodePerf(dayModel, decodeMs, outputTokens)
      }
      return
    }
    if (type === 'tool/call') {
      if (data === null || data === undefined || typeof data.callId !== 'string' || data.callId === '') return
      state.pendingCalls.set(data.callId, time)
      return
    }
    if (type === 'tool/result') {
      const callId = data && data.message && data.message.source ? data.message.source.callId : undefined
      if (typeof callId !== 'string' || !state.pendingCalls.has(callId)) return
      const dispatched = state.pendingCalls.get(callId)
      state.pendingCalls.delete(callId)
      perf.toolMs += Math.max(0, time - dispatched)
      return
    }
    if (type === 'step/end') {
      if (data !== null && data !== undefined && state.lastTurn !== data.turn) {
        perf.turns += 1
        state.lastTurn = data.turn
      }
      perf.steps += 1
      state.openStep = null
      return
    }
    if (type === 'turn/end') {
      state.pendingCalls.clear()
    }
  }
  function foldEvent(sid, wsId, time, type, data) {
    if (!TRACKED_EVENT_TYPES.has(type)) return
    foldPerfEvent(sid, time, type, data)
    if (type === 'turn/end') {
      // Turn end: vendor unknown (a turn may span vendors); count per day only, not attributed
      turnTotal += 1
      const date = dayKey(time)
      if (date < cutoffKey()) return
      ensureDay(date).turns += 1
      return
    }
    if (type !== 'assistant/message') return
    const usage = data && data.usage
    if (usage === undefined || usage === null) return
    const source = sourceOf(data)
    const rawProvider = source && typeof source.provider === 'string' && source.provider !== '' ? source.provider : 'unknown'
    const provider = normalizeVendor(rawProvider)
    const model = source && typeof source.model === 'string' && source.model !== '' ? source.model : 'unknown'
    addUsage(provider, provider + '/' + model, time, usage, false)
  }
  function foldEvents(sid, wsId, events, fromSeq) {
    if (!Array.isArray(events)) return
    if (!perfSessions.has(sid)) {
      perfSessions.add(sid)
      perf.sessionsRead += 1
    }
    for (const ev of events) {
      if (ev === null || ev === undefined) continue
      if (fromSeq !== undefined) {
        const s = typeof ev.seq === 'number' ? ev.seq : -1
        if (s <= fromSeq) continue
      }
      if (TRACKED_EVENT_TYPES.has(ev.type)) foldEvent(sid, wsId, ev.time, ev.type, ev.data)
    }
  }
  function lastSeqOf(events) {
    let last = 0
    for (const ev of events) {
      const s = typeof ev.seq === 'number' ? ev.seq : -1
      if (s > last) last = s
    }
    return last
  }
  function enqueue(sid, task) {
    const prev = chains.get(sid) || Promise.resolve()
    const next = prev.then(() => task(), () => task())
    chains.set(sid, next)
    return next
  }
  function wsForLiveSession(session) {
    return null // this plugin does not filter by workspace; aggregates everything
  }
  async function processLiveEvent(sid, wsId, event) {
    const seq = typeof event.seq === 'number' ? event.seq : -1
    const last = sessionSeq.get(sid)
    if (last === undefined) {
      try {
        const snap = await ctx.sessionQuery.readSession(sid)
        if (snap && Array.isArray(snap.events)) {
          foldEvents(sid, wsId, snap.events)
          sessionSeq.set(sid, lastSeqOf(snap.events))
          sessionCount.add(sid)
        }
      } catch (err) { /* retry on the next event */ }
      return
    }
    if (seq <= last) return
    if (seq > last + 1) {
      try {
        const snap = await ctx.sessionQuery.readSession(sid)
        if (snap && Array.isArray(snap.events)) {
          foldEvents(sid, wsId, snap.events, last)
          sessionSeq.set(sid, lastSeqOf(snap.events))
        }
      } catch (err) { /* keep last; retry later */ }
      return
    }
    foldEvent(sid, wsId, event.time, event.type, event.data)
    sessionSeq.set(sid, seq)
    sessionCount.add(sid)
  }

  // ---------- baseline scan over durable logs ----------
  async function runBaseline() {
    if (scan.started) return
    scan.started = true
    let records = []
    try {
      records = await ctx.sessionQuery.listSessions()
    } catch (err) {
      console.error('[usage-vendor-stats] session list failed:', err)
    }
    scan.total = Array.isArray(records) ? records.length : 0
    for (const record of records) {
      if (record === undefined || record === null || record.header === undefined) {
        scan.scanned += 1
        continue
      }
      const sid = record.header.id
      if (typeof sid !== 'string') {
        scan.scanned += 1
        continue
      }
      await enqueue(sid, async () => {
        try {
          if (sessionSeq.has(sid)) return
          const snap = await ctx.sessionQuery.readSession(sid)
          if (snap && Array.isArray(snap.events)) {
            foldEvents(sid, null, snap.events)
            sessionSeq.set(sid, lastSeqOf(snap.events))
            sessionCount.add(sid)
          }
        } catch (err) {
          sessionSeq.set(sid, -1)
          scan.failed += 1
        } finally {
          scan.scanned += 1
        }
      })
      await ctx.timeout(0)
    }
    scan.done = true
  }

  // ---------- live feed ----------
  ctx.on('session/event', (session, event) => {
    if (event === undefined || event === null) return
    const type = event.type
    if (!TRACKED_EVENT_TYPES.has(type)) return
    const sid = session && session.id
    if (typeof sid !== 'string') return
    enqueue(sid, () => processLiveEvent(sid, null, event))
  })

  // Failed model-request attempts -> error count (per provider + total).
  // DSH 0.4 replaces agent/request-error with the waterfall agent/request-finish;
  // only error/aborted finishes are failures, and the provider lives on config.
  ctx.on('agent/request-finish', (payload, next) => {
    try {
      const kind = payload && payload.reason && payload.reason.kind
      if (kind === 'error' || kind === 'aborted') {
        const provider = payload.config && typeof payload.config.provider === 'string' ? payload.config.provider : 'unknown'
        errors.set(provider, (errors.get(provider) || 0) + 1)
        errorTotal += 1
      }
    } catch (err) { /* count best-effort */ }
    return next()
  })

  // ---------- vendor metadata (alias + type, durable KV) ----------
  async function loadVendorMeta() {
    if (storage === undefined) return
    try {
      const backend = storage.backend.get('json')
      if (backend === undefined || backend === null || backend.kv === undefined) return
      const unit = await backend.kv.open({ name: 'usage_vendor_stats_meta', version: 0, tables: [], hasGlobal: true })
      kvUnit = unit
      const snap = await unit.loadAll()
      const g = snap && snap.global
      if (g !== null && g !== undefined && typeof g === 'object') {
        for (const key of Object.keys(g)) {
          const value = g[key]
          if (value !== null && typeof value === 'object') vendorMeta[key] = value
        }
      }
    } catch (err) {
      console.error('[usage-vendor-stats] vendor meta storage unavailable:', err)
    }
  }
  function persistVendorMeta() {
    const snapshotMeta = {}
    for (const key of Object.keys(vendorMeta)) snapshotMeta[key] = Object.assign({}, vendorMeta[key])
    metaWriteChain = metaWriteChain.then(() => {
      if (kvUnit === null || kvUnit === undefined) return undefined
      return kvUnit.setGlobal(snapshotMeta).catch((err) => {
        console.error('[usage-vendor-stats] vendor meta persist failed:', err)
      })
    })
  }
  function setVendorMeta(vendorId, raw) {
    if (typeof vendorId !== 'string' || vendorId === '') return { ok: false, message: 'bad-vendor', meta: snapshotVendorMeta() }
    const prev = vendorMeta[vendorId] || {}
    const alias = typeof raw.alias === 'string' ? raw.alias.trim().slice(0, 80) : prev.alias
    const type = raw.type === 'subscription' || raw.type === 'api' ? raw.type : prev.type || 'unknown'
    // price: cost per million tokens (CNY) for cost estimation; only finite non-negative numbers accepted
    let price = prev.price
    if (typeof raw.price === 'number' && Number.isFinite(raw.price) && raw.price >= 0) price = raw.price
    vendorMeta[vendorId] = { alias, type, price }
    persistVendorMeta()
    return { ok: true, meta: snapshotVendorMeta() }
  }
  function snapshotVendorMeta() {
    const out = {}
    for (const key of Object.keys(vendorMeta)) out[key] = Object.assign({}, vendorMeta[key])
    return out
  }

  // ---------- runtime-editable market price book (durable KV, hot on next snapshot) ----------
  async function loadPriceBook() {
    try {
      if (storage === undefined) return
      const backend = storage.backend.get('json')
      if (backend === undefined || backend === null || backend.kv === undefined) return
      const unit = await backend.kv.open({ name: 'usage_vendor_stats_prices', version: 0, tables: [], hasGlobal: true })
      priceKvUnit = unit
      const snap = await unit.loadAll()
      const g = snap && snap.global
      if (g !== null && g !== undefined && typeof g === 'object') {
        priceOverrides = normalizeOverrides(g.overrides)
        if (typeof g.updatedAt === 'number' && Number.isFinite(g.updatedAt)) priceUpdatedAt = g.updatedAt
      }
    } catch (err) {
      console.error('[usage-vendor-stats] price book storage unavailable:', err)
    } finally {
      priceLoaded = true
    }
  }
  const priceReady = loadPriceBook()
  function persistPriceOverrides() {
    const doc = { version: PRICE_BOOK_VERSION, updatedAt: priceUpdatedAt, overrides: priceOverrides }
    priceWriteChain = priceWriteChain.catch(() => undefined).then(async () => {
      if (priceKvUnit === null || priceKvUnit === undefined) return undefined
      try {
        return await priceKvUnit.setGlobal(doc)
      } catch (err) {
        console.error('[usage-vendor-stats] price book persist failed:', err)
        throw err
      }
    })
    return priceWriteChain
  }
  function snapshotPricing(modelKeys) {
    const rules = {}
    for (const modelKey of modelKeys) rules[modelKey] = effectiveRuleFor(modelKey, priceOverrides)
    return {
      version: PRICE_BOOK_VERSION,
      currency: PRICE_CURRENCY,
      verifiedAt: MARKET_VERIFIED_AT,
      loaded: priceLoaded,
      updatedAt: priceUpdatedAt,
      rules,
      note: '按各模型公开 API 刊例价（人民币/百万 token）估算，仅供对照，不代表 WorkBuddy/千问办公等实际积分或订阅扣费。',
    }
  }
  ctx.effect(() => () => {
    const unit = kvUnit
    kvUnit = null
    if (unit !== null && unit !== undefined) void unit.close().catch(() => {})
    const priceUnit = priceKvUnit
    priceKvUnit = null
    if (priceUnit !== null && priceUnit !== undefined) void priceUnit.close().catch(() => {})
  })

  // ---------- snapshot for the client ----------
  function snapshot() {
    const cutoff = cutoffKey()
    const byDayArr = []
    const effectiveRuleCache = new Map()
    function ruleOf(modelKey) {
      let rule = effectiveRuleCache.get(modelKey)
      if (rule === undefined) {
        rule = effectiveRuleFor(modelKey, priceOverrides)
        effectiveRuleCache.set(modelKey, rule)
      }
      return rule
    }
    for (const pair of byDay) {
      const date = pair[0]
      const day = pair[1]
      if (date < cutoff) continue
      const ledgerOfDay = costLedger.get(date)
      const modelRows = Array.from(day.byModel, (p) => {
        const hours = ledgerOfDay === undefined ? null : ledgerOfDay.get(p[0])
        return {
          modelKey: p[0],
          calls: p[1].calls,
          input: p[1].input,
          output: p[1].output,
          cacheRead: p[1].cacheRead,
          cacheWrite: p[1].cacheWrite,
          reasoning: p[1].reasoning,
          decodeMs: p[1].decodeMs,
          decodeTokens: p[1].decodeTokens,
          ttftMs: p[1].ttftMs || 0,
          ttftSteps: p[1].ttftSteps || 0,
          cost: costForHours(date, hours, ruleOf(p[0])),
        }
      })
      const vendorCost = new Map()
      for (const row of modelRows) {
        const slash = row.modelKey.indexOf('/')
        const provider = slash >= 0 ? row.modelKey.slice(0, slash) : 'unknown'
        let acc = vendorCost.get(provider)
        if (acc === undefined) {
          acc = emptyCost()
          vendorCost.set(provider, acc)
        }
        addCosts(acc, row.cost)
      }
      const dayCost = emptyCost()
      for (const row of modelRows) addCosts(dayCost, row.cost)
      byDayArr.push({
        date,
        turns: day.turns,
        calls: day.calls,
        tokens: Object.assign({}, day.tokens),
        cost: dayCost,
        byVendor: Array.from(day.byVendor, (p) => ({ vendorId: p[0], turns: p[1].turns, calls: p[1].calls, input: p[1].input, output: p[1].output, cacheRead: p[1].cacheRead, cacheWrite: p[1].cacheWrite, reasoning: p[1].reasoning, decodeMs: p[1].decodeMs, decodeTokens: p[1].decodeTokens, cost: vendorCost.get(p[0]) || emptyCost() })),
        byModel: modelRows,
      })
    }
    byDayArr.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))

    // Monthly aggregation (computed from byDay on the fly; covers all history, not just the heatmap window)
    const byMonthMap = new Map()
    for (const pair of byDay) {
      const date = pair[0]
      const day = pair[1]
      const mk = monthKey(date)
      let mo = byMonthMap.get(mk)
      if (mo === undefined) {
        mo = { month: mk, turns: 0, calls: 0, tokens: emptyTokens(), cost: emptyCost(), byVendor: new Map() }
        byMonthMap.set(mk, mo)
      }
      mo.turns += day.turns
      mo.calls += day.calls
      mo.tokens.input += day.tokens.input
      mo.tokens.output += day.tokens.output
      mo.tokens.cacheRead += day.tokens.cacheRead
      mo.tokens.cacheWrite += day.tokens.cacheWrite
      mo.tokens.reasoning += day.tokens.reasoning
      addCosts(mo.cost, day.cost)
      for (const p of day.byVendor) {
        const vid = p[0]
        const cur = mo.byVendor.get(vid)
        if (cur === undefined) {
          mo.byVendor.set(vid, { vendorId: vid, turns: p[1].turns, calls: p[1].calls, input: p[1].input, output: p[1].output, cacheRead: p[1].cacheRead, cacheWrite: p[1].cacheWrite, reasoning: p[1].reasoning, decodeMs: p[1].decodeMs, decodeTokens: p[1].decodeTokens })
        } else {
          cur.turns += p[1].turns
          cur.calls += p[1].calls
          cur.input += p[1].input
          cur.output += p[1].output
          cur.cacheRead += p[1].cacheRead
          cur.cacheWrite += p[1].cacheWrite
          cur.reasoning += p[1].reasoning
          cur.decodeMs += p[1].decodeMs
          cur.decodeTokens += p[1].decodeTokens
        }
      }
    }
    const byMonthArr = Array.from(byMonthMap, (p) => ({
      month: p[0],
      turns: p[1].turns,
      calls: p[1].calls,
      tokens: p[1].tokens,
      cost: p[1].cost,
      byVendor: Array.from(p[1].byVendor, (q) => ({ vendorId: q[0], turns: q[1].turns, calls: q[1].calls, input: q[1].input, output: q[1].output, cacheRead: q[1].cacheRead, cacheWrite: q[1].cacheWrite, reasoning: q[1].reasoning, decodeMs: q[1].decodeMs, decodeTokens: q[1].decodeTokens })),
    }))
    byMonthArr.sort((a, b) => (a.month < b.month ? -1 : a.month > b.month ? 1 : 0))

    const totals = { turns: turnTotal, calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 }
    for (const pair of vendors) {
      const v = pair[1]
      totals.calls += v.calls
      totals.input += v.input
      totals.output += v.output
      totals.cacheRead += v.cacheRead
      totals.cacheWrite += v.cacheWrite
      totals.reasoning += v.reasoning
    }
    const allCost = emptyCost()
    for (const day of byDayArr) addCosts(allCost, day.cost)

    return {
      scan: { started: scan.started, done: scan.done, scanned: scan.scanned, total: scan.total, failed: scan.failed },
      generatedAt: Date.now(),
      meta: snapshotVendorMeta(),
      vendors: Array.from(vendors, (p) => {
        const v = p[1]
        const meta = vendorMeta[v.id]
        return {
          id: v.id,
          alias: meta && typeof meta.alias === 'string' && meta.alias !== '' ? meta.alias : v.id,
          type: meta && meta.type ? meta.type : 'unknown',
          turns: v.turns,
          calls: v.calls,
          input: v.input,
          output: v.output,
          cacheRead: v.cacheRead,
          cacheWrite: v.cacheWrite,
          reasoning: v.reasoning,
          decodeMs: v.decodeMs,
          decodeTokens: v.decodeTokens,
          modelCount: v.modelKeys.size,
        }
      }),
      models: Array.from(models, (p) => Object.assign({}, p[1], {
        modelKeys: undefined,
        avgTtftMs: p[1].ttftSteps > 0 ? p[1].ttftMs / p[1].ttftSteps : null,
        genTokensPerSec: p[1].decodeMs > 0 ? p[1].decodeTokens / (p[1].decodeMs / 1000) : null,
      })),
      totals: Object.assign({ sessions: sessionCount.size, cost: allCost }, totals),
      byDay: byDayArr,
      byMonth: byMonthArr,
      byHour: Array.from(byHour, (p) => ({ key: p[0], calls: p[1].calls, tokens: Object.assign({}, p[1].tokens) })),
      pricing: snapshotPricing(Array.from(models.keys())),
      health: {
        errors: errorTotal,
        errorsByVendor: Array.from(errors, (p) => ({ vendorId: p[0], errors: p[1] })),
        peakContext: peakContext,
        ttftMs: perf.ttftMs,
        avgTtftMs: perf.ttftSteps > 0 ? perf.ttftMs / perf.ttftSteps : null,
        ttftSteps: perf.ttftSteps,
        genTokensPerSec: perf.decodeMs > 0 ? (perf.decodeTokens / (perf.decodeMs / 1000)) : null,
        decodeMs: perf.decodeMs,
        decodeTokens: perf.decodeTokens,
        llmMs: perf.llmMs,
        toolMs: perf.toolMs,
        steps: perf.steps,
        turns: perf.turns,
        sessionsRead: perf.sessionsRead,
      },
    }
  }

  // ---------- HTTP data routes for the client half ----------
  if (webServer !== undefined) {
    ctx.effect(() => webServer.register({
      kind: 'exact',
      path: '/api/usage-vendor-stats',
      handler: (req, res) => {
        if (!scan.started) void runBaseline()
        if (priceLoaded) sendJson(res, 200, snapshot())
        else void priceReady.then(() => sendJson(res, 200, snapshot()))
      },
    }))
    ctx.effect(() => webServer.register({
      kind: 'exact',
      path: '/api/usage-vendor-stats/vendor',
      handler: async (req, res) => {
        if (req.method !== 'POST') {
          res.statusCode = 405
          res.end()
          return
        }
        const body = await readBody(req, 16 * 1024)
        let args = null
        try {
          args = JSON.parse(body)
        } catch (err) { /* invalid json */ }
        const result = args !== null && args !== undefined && typeof args.vendorId === 'string'
          ? setVendorMeta(args.vendorId, args)
          : { ok: false, message: 'bad-request', meta: snapshotVendorMeta() }
        sendJson(res, 200, result)
      },
    }))
    ctx.effect(() => webServer.register({
      kind: 'exact',
      path: '/api/usage-vendor-stats/prices',
      handler: async (req, res) => {
        if (req.method !== 'POST') {
          res.statusCode = 405
          res.end()
          return
        }
        await priceReady
        const body = await readBody(req, 32 * 1024)
        let args = null
        try { args = JSON.parse(body) } catch (err) { /* invalid json */ }
        if (args === null || typeof args !== 'object' || typeof args.priceKey !== 'string') {
          sendJson(res, 400, { ok: false, message: 'bad-request' })
          return
        }
        const key = args.priceKey
        const validKey = key.startsWith('builtin:') || (key.startsWith('custom:') && key.length > 'custom:'.length)
        if (!validKey || key.length > 240) {
          sendJson(res, 400, { ok: false, message: 'invalid-price-key' })
          return
        }
        try {
          if (args.reset === true) {
            priceOverrides = resetPriceOverride(priceOverrides, key)
          } else {
            const updated = setPriceOverride(priceOverrides, key, args.price)
            priceOverrides = updated.overrides
          }
          priceUpdatedAt = Date.now()
          await persistPriceOverrides()
          sendJson(res, 200, { ok: true, priceKey: key, updatedAt: priceUpdatedAt, snapshot: snapshot() })
        } catch (err) {
          sendJson(res, 400, { ok: false, message: String(err && err.message ? err.message : err) })
        }
      },
    }))
  }

  // ---------- start the historical backfill immediately ----------
  void runBaseline()
  void loadVendorMeta()
}

export { name, inject, apply }
export default { name, inject, apply }
