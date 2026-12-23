import type { NodeData, TrafficLimitType } from '@/stores/nodes'
import type { MetricSeries } from '@/utils/rpc'
import { getTrafficUsed, hasTrafficCycle } from './nodeMetricsHelper'

const HOUR = 3600000
const DAY = HOUR * 24
export const LOOKBACK = 7 * DAY
export const quotaRules: Record<TrafficLimitType, string> = {
  up: '仅上传',
  down: '仅下载',
  sum: '双向合计',
  max: '取较大方向',
  min: '取较小方向',
}
export type TrafficNode = Pick<NodeData, 'uuid' | 'traffic_limit' | 'traffic_limit_type' | 'net_total_up' | 'net_total_down' | 'online' | 'time' | 'traffic_cycle_mode' | 'traffic_cycle_start' | 'traffic_cycle_end' | 'traffic_calibrated'>

export interface TrafficHistory {
  up: number
  down: number
  observed: number
  coverage: number
  latest: number
  start: number
  end: number
}

export function cycleBounds(node: TrafficNode, now: number) {
  const start = Date.parse(node.traffic_cycle_start ?? '')
  const end = Date.parse(node.traffic_cycle_end ?? '')
  if (!hasTrafficCycle(node) || !(start <= now && now < end))
    return null
  return { start, end }
}

// The server already converts counter resets to deltas. A bucket's value is its
// sum, never a cumulative endpoint. Count each complete interval exactly once.
export function readTrafficHistory(node: TrafficNode, series: MetricSeries[], now: number): TrafficHistory | null {
  const cycle = cycleBounds(node, now)
  if (!cycle)
    return null
  const start = Math.max(now - LOOKBACK, cycle.start)
  const needed = node.traffic_limit_type === 'up' ? ['up'] : node.traffic_limit_type === 'down' ? ['down'] : ['up', 'down']
  const samples = new Map<number, { up?: number, down?: number }>()
  let interval = -1
  for (const direction of needed) {
    const matches = series.filter(s => s.entity_id === node.uuid && s.metric_key === `traffic.${direction}`)
    const source = matches[0]
    if (!source || matches.length !== 1 || !Array.isArray(source.points))
      return null
    if (source.downsampled && source.downsample_algorithm !== 'sum')
      return null
    const step = source.downsampled ? Number(source.interval_seconds) * 1000 : 0
    if (!Number.isFinite(step) || (source.downsampled && !(step > 0 && step <= HOUR * 3)) || (interval !== -1 && interval !== step))
      return null
    interval = step
    for (const point of source.points) {
      const at = Date.parse(point?.time)
      if (!(at >= start && at + step <= now) || typeof point.value !== 'number' || !Number.isFinite(point.value) || point.value < 0 || point.count === 0)
        continue
      const sample = samples.get(at) ?? {}
      if (direction === 'up')
        sample.up = point.value
      else
        sample.down = point.value
      samples.set(at, sample)
    }
  }
  let observed = 0
  let latest = 0
  let up = 0
  let down = 0
  for (const [at, sample] of [...samples].sort(([a], [b]) => a - b)) {
    if ((sample.up == null && needed.includes('up')) || (sample.down == null && needed.includes('down')))
      continue
    if (at < latest)
      continue
    const elapsed = interval || (latest && at - latest <= 15 * 60000 ? at - latest : 0)
    latest = at + interval
    if (elapsed <= 0)
      continue
    observed += elapsed
    up += sample.up ?? 0
    down += sample.down ?? 0
  }
  return observed > 0 ? { up, down, observed, coverage: observed / (now - start), latest, start: cycle.start, end: cycle.end } : null
}

export function projectTraffic(node: TrafficNode, history: TrafficHistory | null, now: number) {
  const cycle = cycleBounds(node, now)
  const used = getTrafficUsed(node)
  const limit = node.traffic_limit
  const remaining = limit > 0 ? Math.max(0, limit - used) : null
  const result = { cycle, used, remaining, daily: null as number | null, exhaustAt: null as number | null, risk: false }
  if (!Number.isFinite(used) || !Number.isFinite(limit) || !Number.isFinite(node.net_total_up) || !Number.isFinite(node.net_total_down) || node.net_total_up < 0 || node.net_total_down < 0 || !node.time)
    return { ...result, remaining: null, reason: '等待有效流量上报' }
  if (node.traffic_cycle_mode === 'manual')
    return { ...result, reason: '手动重置，没有固定的重置日期' }
  if (!hasTrafficCycle(node))
    return { ...result, reason: '未提供服务端账期，仅展示累计用量' }
  if (!cycle)
    return { ...result, remaining: null, reason: '等待当前账期更新' }
  if (!Object.hasOwn(quotaRules, node.traffic_limit_type))
    return { ...result, remaining: null, reason: '配额口径未知，暂停预测' }
  if (remaining === null)
    return { ...result, reason: '未设置流量上限' }
  const reported = Date.parse(node.time)
  if (!node.online || !(reported >= cycle.start && reported < cycle.end && Math.abs(now - reported) <= 15 * 60000))
    return { ...result, reason: '节点离线或上报过期，暂停预测' }
  if (remaining === 0)
    return { ...result, risk: true, reason: '已达配额' }
  if (!history || !Number.isFinite(history.up + history.down + history.coverage + history.observed + history.latest)
    || history.start !== cycle.start || history.end !== cycle.end
    || history.observed < DAY || history.coverage < 0.8 || now - history.latest > 3 * HOUR) {
    return { ...result, reason: '近期有效样本不足，暂不预测' }
  }

  const up = history.up * DAY / history.observed
  const down = history.down * DAY / history.observed
  // Directional quotas can switch sides during the cycle. Project the two
  // counters independently before applying the provider's billing rule.
  const days = (used: number, rate: number) => used >= limit ? 0 : rate > 0 ? (limit - used) / rate : Infinity
  const upDays = days(node.net_total_up, up)
  const downDays = days(node.net_total_down, down)
  const daysLeft = {
    up: upDays,
    down: downDays,
    max: Math.min(upDays, downDays),
    min: Math.max(upDays, downDays),
    sum: days(used, up + down),
  }[node.traffic_limit_type]
  const daily = getTrafficUsed({ net_total_up: up, net_total_down: down, traffic_limit_type: node.traffic_limit_type })
  const exhaustAt = now + daysLeft * DAY
  if (exhaustAt < cycle.end)
    return { ...result, daily, exhaustAt, risk: true, reason: '预计重置前用尽' }
  return { ...result, daily, reason: '预计可用至重置' }
}

export function trafficDate(timestamp: number, zone?: string) {
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: zone,
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(timestamp)
}
