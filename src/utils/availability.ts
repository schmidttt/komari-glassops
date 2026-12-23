const DAY = 86400
export const WINDOW_SECONDS = DAY * 30

export interface Availability {
  from: string
  to: string
  state: string
  offline: number
  observed: number
  count: number
  uptime: number | null
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function count(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

export function parseAvailability(data: unknown, uuid: string): Availability | null {
  if (!object(data) || data.schemaVersion !== 1 || !Array.isArray(data.nodes)
    || typeof data.windowStart !== 'string' || typeof data.windowEnd !== 'string'
    || Date.parse(data.windowEnd) - Date.parse(data.windowStart) !== WINDOW_SECONDS * 1000) {
    return null
  }
  const node = data.nodes.find(n => object(n) && n.uuid === uuid)
  if (!object(node) || !count(node.observableSeconds) || !count(node.unobservedSeconds) || !count(node.onlineSeconds)
    || !count(node.offlineSeconds) || !count(node.outageCount)
    || node.observableSeconds + node.unobservedSeconds !== WINDOW_SECONDS
    || node.onlineSeconds + node.offlineSeconds !== node.observableSeconds) {
    return null
  }
  const uptime = node.uptimeRatio
  if (node.observableSeconds && (typeof uptime !== 'number' || !Number.isFinite(uptime) || uptime < 0 || uptime > 1
    || Math.abs(1 - node.offlineSeconds / node.observableSeconds - uptime) > 0.0001)) {
    return null
  }
  return {
    from: data.windowStart,
    to: data.windowEnd,
    observed: node.observableSeconds,
    offline: node.offlineSeconds,
    uptime: node.observableSeconds >= DAY && typeof uptime === 'number' ? uptime : null,
    count: node.outageCount,
    state: node.currentState === 'offline' || node.currentState === 'online' ? node.currentState : 'unknown',
  }
}

export interface Outage {
  start: number
  end: number | null
  status: 'recovered' | 'ongoing' | 'unknown'
}

export function parseOutages(data: unknown, uuid: string, summary: Availability): Outage[] | null {
  if (!object(data) || data.schemaVersion !== 1 || !Array.isArray(data.events) || data.events.length > 100)
    return null
  const from = Date.parse(summary.from)
  const to = Date.parse(summary.to)
  const changes: { time: number, state: 'online' | 'offline' | 'gap', session: string }[] = []
  for (const event of data.events) {
    if (!object(event))
      continue
    if (event.type === 'observer_gap' && typeof event.from === 'string') {
      changes.push({ time: Date.parse(event.from), state: 'gap', session: '' })
      continue
    }
    if (event.type !== 'node_state' || event.nodeUuid !== uuid || typeof event.at !== 'string'
      || (event.state !== 'online' && event.state !== 'offline')) {
      continue
    }
    const time = Date.parse(event.at)
    if (time >= from && time <= to)
      changes.push({ time, state: event.state, session: typeof event.sessionId === 'string' ? event.sessionId : '' })
  }

  // UUID-filtered event queries omit observer gaps. A session change must
  // terminate the old outage without asserting a recovery or a duration.
  const outages: Outage[] = []
  let pending: Outage | undefined
  let session = ''
  for (const event of changes.sort((a, b) => a.time - b.time)) {
    if (!event.session || event.session !== session)
      pending = undefined
    session = event.session
    if (event.state === 'offline' && !pending) {
      pending = { start: event.time, end: null, status: 'unknown' }
      outages.push(pending)
    }
    if (event.state === 'online' && pending) {
      if (event.time > pending.start) {
        pending.end = event.time
        pending.status = 'recovered'
      }
      pending = undefined
    }
  }
  if (pending && summary.state === 'offline' && session)
    pending.status = 'ongoing'
  return outages.reverse()
}

export function durationText(seconds: number) {
  if (seconds < 60)
    return `${Math.floor(seconds)} 秒`
  if (seconds < 3600)
    return `${Math.floor(seconds / 60)} 分 ${Math.floor(seconds % 60)} 秒`
  if (seconds < DAY)
    return `${Math.floor(seconds / 3600)} 小时 ${Math.floor(seconds / 60) % 60} 分`
  const days = Math.floor(seconds / DAY)
  return `${days} 天${seconds % DAY ? ` ${Math.floor(seconds / 3600) % 24} 小时` : ''}`
}
