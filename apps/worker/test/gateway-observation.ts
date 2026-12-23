import assert from 'node:assert/strict'
import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import gatewayModule from '../../gateway/index.ts'
import { createDispatcher } from '../../gateway/preview-dispatcher.ts'

const gateway = 'default' in gatewayModule ? gatewayModule.default as typeof gatewayModule : gatewayModule

type Hop = 'gateway' | 'access' | 'selector' | 'variant' | 'baseline' | 'asset' | 'neighbor'
type Signal = 'log' | 'trace' | 'metric'
type Loss = Signal | 'collector'
type Context = { id: string; span: string; hop: Hop }
type Boundary = (request: Request) => Promise<Response>
const bucket = (status: number) => status >= 500 ? 'error' : status === 401 || status === 403
  ? 'denied' : status >= 400 ? 'client_error' : 'success'

// Local, private collector. Context comes from the invocation, never a request
// header. The effect journal stays with the test driver across collector loss.
function gatewayObserver() {
  const digest = createHash('sha256')
  for (const source of ['../../gateway/index.ts', '../../gateway/scope.ts', '../../gateway/preview-dispatcher.ts', '../src/index.ts']) {
    digest.update(readFileSync(new URL(source, import.meta.url)))
  }
  const release = digest.digest('hex')
  const context = new AsyncLocalStorage<Context>()
  const scope = { release, environment: 'local', operation: 'protected_route', role: 'gateway' }
  const reader = Symbol('local-reader')
  const rows: Array<typeof scope & Context & {
    signal: Signal; outcome: string; duration_ms: number; parent?: string; event?: string; target?: string
  }> = []
  let drop: Loss | undefined
  let closed = false

  function read(key: symbol, candidate: string) {
    if (closed || key !== reader || candidate !== release) throw new Error('Observation denied')
    return structuredClone(rows)
  }

  function recordLog(raw: string) {
    if (drop === 'log' || drop === 'collector') throw new Error('Local sink unavailable')
    const current = context.getStore()
    if (!current) throw new Error('Unscoped event')
    const event = JSON.parse(raw)
    assert.deepEqual(Object.keys(event).sort(), ['duration_ms', 'event', 'outcome', 'target'])
    assert.equal(event.event, 'gateway_request')
    assert.ok(['reader', 'admin', 'operations', 'monitoring', 'status'].includes(event.target))
    rows.push({ ...scope, ...current, signal: 'log', ...event })
  }

  function boundary(hop: Hop, work: Boundary): Boundary {
    return async request => {
      const parent = context.getStore()
      const current = { id: parent?.id ?? randomUUID(), span: randomUUID(), hop }
      const started = performance.now()
      let status = 503
      try {
        const response = await context.run(current, () => work(request))
        status = response.status
        return response
      } finally {
        const duration_ms = performance.now() - started
        const result = { ...scope, ...current, outcome: bucket(status), duration_ms }
        if (drop !== 'trace' && drop !== 'collector') rows.push({ ...result, signal: 'trace', parent: parent?.span })
        // The private exemplar links a delta to its trace. Only bounded
        // outcomes become counter and latency distribution keys.
        if (hop === 'gateway' && drop !== 'metric' && drop !== 'collector') rows.push({ ...result, signal: 'metric' })
      }
    }
  }

  function verify(id: string, expected: Hop[], status: number) {
    const records = read(reader, release).filter(row => row.id === id)
    const spans = records.filter(row => row.signal === 'trace')
    const logs = records.filter(row => row.signal === 'log')
    const metrics = records.filter(row => row.signal === 'metric')
    const missing: Signal[] = []
    if (spans.length !== expected.length) missing.push('trace')
    if (logs.length !== expected.filter(hop => hop === 'gateway' || hop === 'variant').length) missing.push('log')
    if (metrics.length !== 1) missing.push('metric')
    if (missing.length) return missing
    assert.deepEqual(spans.map(row => row.hop), expected)
    assert.equal(new Set(spans.map(row => row.span)).size, spans.length)
    const root = spans.at(-1)!
    assert.equal(root.hop, 'gateway')
    assert.equal(root.parent, undefined)
    assert.equal(root.outcome, bucket(status))
    assert.equal(metrics[0].span, root.span)
    assert.equal(metrics[0].outcome, root.outcome)
    assert.equal(metrics[0].duration_ms, root.duration_ms)
    for (const [i, span] of spans.entries()) {
      if (span !== root) assert.ok(spans.slice(i + 1).some(next => next.span === span.parent))
      if (span.hop === 'gateway' || span.hop === 'variant') {
        assert.deepEqual(logs.filter(log => log.span === span.span).map(log => log.outcome), [span.outcome])
      }
    }
    assert.ok(records.every(row => Number.isFinite(row.duration_ms) && row.duration_ms >= 0))
    return missing
  }

  return {
    release, reader, read, recordLog, boundary, verify,
    lose: (signal?: Loss) => { drop = signal },
    current: () => context.getStore()!.id,
    close() { rows.length = 0; closed = true; context.disable() },
  }
}

export async function verifyGatewayEvidence({ identity, operator, viewer, wrongAudience, expired }: {
  identity: Boundary; operator: string; viewer: string; wrongAudience: string; expired: string
}) {
  const observer = gatewayObserver()
  const { release, reader, read, boundary } = observer
  const selector = 'branch-' + 'a'.repeat(24)
  const neighbor = 'branch-' + 'c'.repeat(24)
  const revision = 'b'.repeat(40)
  const dispatcher = createDispatcher()
  const journal = new Map<string, Hop[]>()
  let retired = false
  let unavailable = false
  let unsafe = false
  let leaked = false
  function binding(hop: Hop, run: Boundary) {
    return { fetch: boundary(hop, async req => {
      const id = observer.current()
      journal.get(id)!.push(hop)
      if (req.headers.has('CF-Access-Client-Secret') || req.headers.has('CF-Access-Client-Id')) unsafe = true
      return run(req)
    }) }
  }
  const access = binding('access', identity)
  const asset = binding('asset', async () => {
    if (unavailable) throw new Error('private-sentinel')
    return new Response('selected')
  })
  const variant = binding('variant', async req => {
    return gateway.fetch(req, {
      API: access, ADMIN_UI: asset, STATUS_UI: asset,
      PREVIEW_SELECTOR: selector, PREVIEW_RELEASE: revision,
    } as never)
  })
  const route = binding('selector', req => dispatcher.fetch(req, {
    FLAGS: {
      getBooleanDetails: async () => ({ value: true }),
      getObjectDetails: async (name: string) => retired
        ? { errorCode: 'FLAG_NOT_FOUND', value: {} }
        : { value: { selector: name.endsWith(selector.slice(7)) ? selector : neighbor, release: revision } },
    },
    ['PREVIEW_BRANCH_' + selector.slice(7).toUpperCase() + '_' + revision.toUpperCase()]: variant,
    ['PREVIEW_BRANCH_' + neighbor.slice(7).toUpperCase() + '_' + revision.toUpperCase()]:
      binding('neighbor', async () => new Response('neighbor')),
  } as never))
  const ingress = boundary('gateway', req => {
    journal.set(observer.current(), [])
    return gateway.fetch(req, {
      API: access, PREVIEW_DISPATCHER: route,
      STATUS_UI: binding('baseline', async () => new Response('baseline')),
      ADMIN_UI: binding('baseline', async () => new Response('baseline-admin')),
    } as never)
  })
  const issued = new Set<string>()
  const cases: Record<string, number> = {}
  async function exercise(token: string, selection: string | undefined, status: number, effects: Hop[], spans: Hop[],
    { admin = false, lose }: { admin?: boolean; lose?: Loss } = {}) {
    observer.lose(lose)
    const before = journal.size
    const path = admin ? '/admin/assets/private-sentinel.js' : '/assets/private-sentinel.js'
    const response = await ingress(new Request('https://status.example' + path + '?private-sentinel', {
      headers: {
        'Cf-Access-Jwt-Assertion': token, 'CF-Access-Client-Secret': 'private-sentinel',
        'CF-Access-Client-Id': 'private-sentinel', 'X-Status-Preview-Release': 'forged',
        'X-Fixture-Trace': 'forged', cookie: 'private-sentinel', authorization: 'Bearer private-sentinel',
        ...(selection === undefined ? {} : { 'X-Status-Preview': selection }),
      },
    }))
    const body = await response.text()
    assert.equal(response.status, status)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    if (status === 200) {
      assert.equal(body, selection ? 'selected' : 'baseline')
      assert.equal(response.headers.get('X-Status-Preview-Commit'), selection ? revision : null)
    } else assert.ok(!/selected|baseline|neighbor|private-sentinel/.test(body))
    assert.equal(journal.size, before + 1)
    const id = [...journal.keys()].at(-1)!
    assert.ok(!issued.has(id) && id !== 'forged')
    issued.add(id)
    assert.deepEqual(journal.get(id), effects)
    const expectedLoss = lose === 'collector' ? ['trace', 'log', 'metric'] : lose ? [lose] : []
    assert.deepEqual(observer.verify(id, [...spans, 'gateway'], status), expectedLoss)
    cases[status] = (cases[status] ?? 0) + 1
  }

  const original = console.log
  const errors: unknown[][] = []
  const previousError = console.error
  const selected: Hop[] = ['access', 'selector', 'variant', 'access', 'asset']
  const completed: Hop[] = ['access', 'access', 'asset', 'variant', 'selector']
  try {
    console.log = (raw: string) => {
      if (/private-sentinel|example\.com|status\.example|https?:|branch-|forged|Bearer|@|eyJ/.test(raw)) leaked = true
      observer.recordLog(raw)
    }
    console.error = (...args: unknown[]) => { errors.push(args) }
    assert.deepEqual(read(reader, release), [])
    await exercise(viewer, undefined, 200, ['access', 'baseline'], ['access', 'baseline'])
    await exercise(viewer, selector, 200, selected, completed)
    await exercise(operator, 'malformed', 400, [], [])
    for (const token of [wrongAudience, expired, '']) await exercise(token, selector, 401, ['access'], ['access'])
    await exercise(viewer, selector, 403, selected.slice(0, -1), ['access', 'access', 'variant', 'selector'], { admin: true })
    await exercise(operator, selector, 200, selected, completed, { admin: true })
    // A live neighboring route has a real binding. A stale mapping must
    // never enter it even if the stored release itself is valid.
    await exercise(operator, 'branch-' + 'd'.repeat(24), 404, ['access', 'selector'], ['access', 'selector'])
    retired = true
    await exercise(viewer, selector, 404, ['access', 'selector'], ['access', 'selector'])
    retired = false
    unavailable = true
    await exercise(operator, selector, 503, selected, completed)
    unavailable = false
    await exercise(viewer, selector, 200, selected, completed)
    for (const lose of ['log', 'trace', 'metric'] as const) {
      await exercise(wrongAudience, selector, 401, ['access'], ['access'], { lose })
      await exercise(viewer, selector, 200, selected, completed)
    }
    await exercise(operator, selector, 200, selected, completed, { lose: 'collector' })
    await exercise(viewer, selector, 200, selected, completed)
    assert.equal(unsafe, false)
    assert.equal(leaked, false)
    assert.throws(() => read(Symbol('local-reader'), release), /denied/)
    assert.throws(() => read(reader, 'other-build'), /denied/)
    const rows = read(reader, release)
    const raw = JSON.stringify([rows, errors])
    assert.ok(!/private-sentinel|example\.com|status\.example|https?:|branch-|forged|Bearer|@|eyJ/.test(raw))
    assert.deepEqual(errors, [])
    const metrics = rows.filter(row => row.signal === 'metric')
    assert.equal(metrics.length, journal.size - 2)
    const counts = Object.fromEntries(Object.entries(Object.groupBy(metrics, row => row.outcome))
      .map(([name, values]) => [name, values!.length]))
    assert.deepEqual(counts, { success: 8, denied: 6, client_error: 3, error: 1 })
    const latency = metrics.map(row => row.duration_ms).sort((a, b) => a - b)
    return { release, invocations: journal.size, cases, counts, detectedGaps: 4,
      medianMs: latency[Math.floor(latency.length / 2)], maxMs: latency.at(-1) }
  } finally {
    console.log = original
    console.error = previousError
    observer.close()
    assert.throws(() => read(reader, release), /denied/)
    journal.clear()
  }
}
