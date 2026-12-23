import type { Availability } from '@/utils/availability'
import { SharedCache } from '@/services/cache.service'
import { requestManager } from '@/services/request.service'
import { ApiError, getSharedApi } from '@/utils/api'
import { parseAvailability, parseOutages } from '@/utils/availability'

const summaries = new SharedCache<Availability>({ ttl: 30000, maxSize: 50 })
const policy = { timeout: 6000, retryAttempts: 0 }

export async function loadAvailability(uuid: string, force: boolean) {
  const key = `availability:public:v1:30:${uuid}`
  const cached = summaries.get(key)
  if (!force && cached)
    return cached
  const payload = await requestManager.run(key, signal => getSharedApi().getAvailabilitySummary(uuid, signal), policy)
  const summary = parseAvailability(payload, uuid)
  if (!summary)
    throw new Error('Invalid availability response')
  return summaries.set(key, summary)
}

export async function loadOutages(uuid: string, summary: Availability) {
  const { from, to } = summary
  const payload = await requestManager.run(
    `availability:admin:v1:${uuid}:${from}:${to}:100`,
    signal => getSharedApi().getAvailabilityEvents(uuid, from, to, signal),
    policy,
  )
  const events = parseOutages(payload, uuid, summary)
  if (!events)
    throw new Error('Invalid event response')
  return events
}

export function availabilityError(error: unknown) {
  if (error instanceof ApiError && (error.code === 403 || error.code === 401))
    return '当前账号无权查看，或登录已过期。'
  if (error instanceof ApiError && (error.code === 404 || error.code === 200))
    return '未检测到可用的 Availability History 接口，请确认服务端已安装并启用该插件。'
  return '暂时无法读取记录，请稍后重试。'
}
