import type { MetricSeries } from '../../src/utils/rpc'
import type { TrafficNode } from '../../src/utils/trafficCycle'
import { expect, test } from '@playwright/test'
import { parseAvailability, parseOutages } from '../../src/utils/availability'
import { cycleBounds, projectTraffic, readTrafficHistory, trafficDate } from '../../src/utils/trafficCycle'

const hour = 3600000
const day = 24 * hour
const now = Date.parse('2026-12-23T08:00:00Z')
const iso = (time: number) => new Date(time).toISOString()
const node: TrafficNode = {
  uuid: 'test',
  online: true,
  time: iso(now),
  traffic_cycle_mode: 'monthly',
  traffic_cycle_start: iso(now - 10 * day),
  traffic_cycle_end: iso(now + 20 * day),
  net_total_up: 70,
  net_total_down: 10,
  traffic_limit: 100,
  traffic_limit_type: 'sum',
}
function series(key: string, daily: number, count = 168): MetricSeries {
  return {
    entity_id: node.uuid,
    metric_key: key,
    count,
    downsampled: true,
    downsample_algorithm: 'sum',
    interval_seconds: 3600,
    points: Array.from({ length: count }, (_, i) => ({ time: iso(now - (count - i) * hour), value: daily / 24 })),
  }
}
const history = [series('traffic.up', 2), series('traffic.down', 30)]
const sample = readTrafficHistory(node, history, now)!

for (const [rule, used, days] of [['sum', 80, 0.625], ['up', 70, 15], ['down', 10, 3], ['max', 70, 3], ['min', 10, 15]] as const) {
  test(`quota ${rule} projects directional crossing from the server's adjusted bytes`, () => {
    const result = projectTraffic({ ...node, traffic_limit_type: rule, traffic_calibrated: true }, sample, now)
    expect(result.used).toBe(used)
    expect(result.remaining).toBe(100 - used)
    expect(result.exhaustAt).toBeCloseTo(now + days * day, 1)
    expect(result.risk).toBe(true)
  })
}

test('fixed days and month-end use server instants, not a billing-cycle or uptime guess', () => {
  const boundary = Date.parse('2027-02-28T00:00:00+08:00')
  const short = { ...node, traffic_cycle_start: '2027-01-31T00:00:00+08:00', traffic_cycle_end: iso(boundary) }
  expect(cycleBounds(short, boundary - 1)?.end).toBe(boundary)
  expect(cycleBounds(short, boundary)).toBeNull()
  expect(trafficDate(boundary, 'Asia/Shanghai')).toContain('02/28')
  expect(trafficDate(boundary, 'America/Los_Angeles')).toContain('02/27')
  const fixed = { ...node, traffic_cycle_mode: 'fixed_days' as const, traffic_cycle_end: iso(now + hour) }
  expect(projectTraffic(fixed, readTrafficHistory(fixed, history, now), now)).toMatchObject({ risk: false, exhaustAt: null, reason: '预计可用至重置' })
  expect(projectTraffic(fixed, sample, now).daily).toBeNull()
})

test('counter resets and calibrated totals are never added to historical deltas', () => {
  const rebooted = { ...node, uptime: 1, traffic_calibrated: true }
  expect(projectTraffic(rebooted, sample, now).daily).toBeCloseTo(32)
  expect(projectTraffic({ ...rebooted, uptime: 100000 } as TrafficNode, sample, now).daily).toBeCloseTo(32)
  const raw = { ...series('traffic.up', 24, 3), downsampled: false, points: [0, 10, 30, 40].map((m, i) => ({ time: iso(now - (40 - m) * 60000), value: [5000, 5, 99, 8][i]! })) }
  expect(readTrafficHistory({ ...node, traffic_limit_type: 'up' }, [raw], now)).toMatchObject({ up: 13, observed: 20 * 60000 })
})

test('only matching complete current-cycle buckets contribute to coverage', () => {
  const current = { ...node, traffic_cycle_start: iso(now - 30 * hour) }
  const up = series('traffic.up', 24)
  up.points.push(up.points[167]!, { time: iso(now), value: 500 })
  up.points[150]!.value = null
  const h = readTrafficHistory(current, [up, history[1]!], now)!
  expect(h.observed).toBe(29 * hour)
  expect(h.up).toBe(29)
  expect(h.coverage).toBeCloseTo(29 / 30)
  expect(readTrafficHistory(node, [history[0]!, { ...history[1]!, entity_id: 'other' }], now)).toBeNull()
  expect(readTrafficHistory(node, [history[0]!, { ...history[1]!, downsample_algorithm: 'avg' }], now)).toBeNull()
})

test('manual mode, unknown rules, invalid counters and old cycles give no false remaining quota', () => {
  expect(projectTraffic({ ...node, traffic_cycle_mode: 'manual' }, sample, now)).toMatchObject({ daily: null, remaining: 20 })
  for (const patch of [{ traffic_limit_type: 'unknown' }, { net_total_down: Number.NaN }, { traffic_cycle_end: iso(now) }, { net_total_up: -1 }])
    expect(projectTraffic({ ...node, ...patch } as TrafficNode, sample, now)).toMatchObject({ daily: null, remaining: null })
})

test('insufficient, absent, stale or incomplete data never produces an exhaustion forecast', () => {
  for (const h of [null, { ...sample, coverage: 0.79 }, { ...sample, observed: 23 * hour }, { ...sample, latest: now - 4 * hour }])
    expect(projectTraffic(node, h, now).exhaustAt).toBeNull()
  for (const patch of [{ online: false }, { time: iso(now - hour) }, { traffic_cycle_mode: 'agent' }, { traffic_cycle_mode: undefined }, { traffic_cycle_end: 'bad' }, { traffic_limit: 0 }] as const)
    expect(projectTraffic({ ...node, ...patch }, sample, now).daily).toBeNull()
  expect(projectTraffic({ ...node, traffic_limit: 70 }, null, now)).toMatchObject({ remaining: 0, risk: true })
  expect(projectTraffic(node, { ...sample, up: 0, down: 0 }, now).exhaustAt).toBeNull()
})

const stats = { uuid: 'test', offlineSeconds: 60, observableSeconds: 86400, onlineSeconds: 86340, unobservedSeconds: 29 * 86400, outageCount: 1, uptimeRatio: 0.9993, currentState: 'online' }
const payload = { schemaVersion: 1, windowStart: iso(now - 30 * day), windowEnd: iso(now), nodes: [stats] }
const summary = parseAvailability(payload, 'test')!
const state = (id: string, state: string, minutes: number) => ({ type: 'node_state', sessionId: id, nodeUuid: 'test', at: iso(now - minutes * 60000), state })
const events = (...events: unknown[]) => ({ schemaVersion: 1, events })

test('unobserved time stays out of the uptime denominator and short observation is suppressed', () => {
  expect(summary.uptime).toBe(0.9993)
  expect(parseAvailability({ ...payload, nodes: [{ ...stats, onlineSeconds: 0, offlineSeconds: 0, observableSeconds: 0, unobservedSeconds: 2592000, uptimeRatio: null }] }, 'test')?.uptime).toBeNull()
  expect(parseAvailability({ ...payload, nodes: [{ ...stats, onlineSeconds: 60, offlineSeconds: 0, observableSeconds: 60, unobservedSeconds: 2591940, uptimeRatio: 1 }] }, 'test')?.uptime).toBeNull()
  expect(parseAvailability(payload, 'other')).toBeNull()
  expect(parseAvailability({ ...payload, schemaVersion: 2 }, 'test')).toBeNull()
  expect(parseAvailability({ ...payload, nodes: [{ ...stats, offlineSeconds: -1 }] }, 'test')).toBeNull()
})

test('outages sort, deduplicate and ignore foreign nodes, Ping and out-of-window events', () => {
  const list = events(state('a', 'online', 1), state('a', 'offline', 2), state('a', 'offline', 2), { ...state('a', 'offline', 4), nodeUuid: 'other' }, { ...state('a', 'offline', 5), type: 'ping' }, state('a', 'offline', 99999))
  expect(parseOutages(list, 'test', summary)).toEqual([{ start: now - 120000, end: now - 60000, status: 'recovered' }])
})

test('missing observer time or a changed session never becomes a false recovery', () => {
  for (const list of [
    events(state('a', 'offline', 5), state('b', 'online', 1)),
    events(state('a', 'offline', 5), { type: 'observer_gap', from: iso(now - 120000) }, state('a', 'online', 1)),
    events(state('', 'offline', 5), state('', 'online', 1)),
  ])
    expect(parseOutages(list, 'test', summary)).toEqual([{ start: now - 300000, end: null, status: 'unknown' }])
  expect(parseOutages(events(state('a', 'offline', 1)), 'test', { ...summary, state: 'offline' })?.[0]?.status).toBe('ongoing')
  expect(parseOutages(null, 'test', summary)).toBeNull()
})
