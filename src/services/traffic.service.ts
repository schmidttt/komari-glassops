import type { TrafficHistory, TrafficNode } from '@/utils/trafficCycle'
import { queryMetrics } from '@/services/metrics.service'
import { requestManager } from '@/services/request.service'
import { getSharedRpc } from '@/utils/rpc'
import { cycleBounds, LOOKBACK, readTrafficHistory } from '@/utils/trafficCycle'

export async function loadTrafficHistory(nodes: TrafficNode[], now: number) {
  const eligible = nodes.filter(node => node.online && node.traffic_limit > 0 && cycleBounds(node, now))
  const history = new Map<string, TrafficHistory>()
  for (let offset = 0; offset < eligible.length; offset += 20) {
    const batch = eligible.slice(offset, offset + 20)
    const start = Math.max(now - LOOKBACK, Math.min(...batch.map(node => Date.parse(node.traffic_cycle_start!))))
    if (start >= now)
      continue
    const result = await queryMetrics({
      metric_keys: ['traffic.up', 'traffic.down'],
      entity_ids: batch.map(node => node.uuid),
      start: new Date(start).toISOString(),
      end: new Date(now).toISOString(),
      aggregation: 'sum',
      max_points: 672,
      fill_empty: false,
    })
    for (const node of batch) {
      const sample = readTrafficHistory(node, result?.series ?? [], now)
      if (sample)
        history.set(node.uuid, sample)
    }
  }
  return history
}

export async function loadTrafficConfig(node: TrafficNode) {
  const config = await requestManager.run(
    `admin:traffic:${node.uuid}:${node.traffic_cycle_start}:${node.traffic_cycle_end}`,
    signal => getSharedRpc().getClientTraffic(node.uuid, signal),
    { retryAttempts: 0 },
  )
  if (config?.uuid !== node.uuid || config.mode !== node.traffic_cycle_mode
    || Date.parse(config.cycle_start_at ?? '') !== Date.parse(node.traffic_cycle_start ?? '')
    || Date.parse(config.cycle_end_at ?? '') !== Date.parse(node.traffic_cycle_end ?? '')) {
    return null
  }
  let timezone: string | undefined
  if (config.timezone) {
    try {
      timezone = new Intl.DateTimeFormat('zh-CN', { timeZone: config.timezone }).resolvedOptions().timeZone
    }
    catch { /* Use browser time for unsupported zones. */ }
  }
  return { timezone, resetDay: config.reset_day, intervalDays: config.interval_days, hasBaseline: config.has_baseline }
}
