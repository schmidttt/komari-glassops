import type { NodeData } from '@/stores/nodes'
import type { TrafficHistory } from '@/utils/trafficCycle'
import { useNow } from '@vueuse/core'
import { computed, ref, shallowRef, watch } from 'vue'
import { loadTrafficConfig, loadTrafficHistory } from '@/services/traffic.service'
import { useAppStore } from '@/stores/app'
import { hasTrafficCycle } from '@/utils/nodeMetricsHelper'
import { projectTraffic, trafficDate } from '@/utils/trafficCycle'

export function useTrafficCycle(node: NodeData) {
  const app = useAppStore()
  const clock = useNow({ interval: 30000 })
  const now = computed(() => clock.value.getTime())
  const history = shallowRef<TrafficHistory | null>(null)
  const config = shallowRef<Awaited<ReturnType<typeof loadTrafficConfig>>>(null)
  const loading = ref(false)
  const failed = ref(false)
  const revision = ref(0)
  const refresh = () => revision.value++
  const zone = computed(() => config.value?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone)
  const date = (time: number) => trafficDate(time, zone.value)
  const projection = computed(() => projectTraffic(node, config.value?.hasBaseline === false ? null : history.value, now.value))
  const mode = computed(() => {
    const settings = config.value
    if (node.traffic_cycle_mode === 'monthly')
      return settings && settings.resetDay > 0 ? `每月 ${settings.resetDay} 日重置` : '按月重置'
    if (node.traffic_cycle_mode === 'fixed_days')
      return settings && settings.intervalDays > 0 ? `每 ${settings.intervalDays} 天重置` : '固定天数'
    if (node.traffic_cycle_mode === 'manual')
      return '手动重置'
    return node.traffic_cycle_mode === 'agent' ? 'Agent 累计' : '累计流量'
  })
  watch(() => [node.traffic_cycle_mode, node.traffic_cycle_start, node.traffic_cycle_end, node.traffic_calibrated, node.traffic_limit, node.traffic_limit_type, node.online, app.privateFeaturesAllowed, revision.value], async (_, __, cleanup) => {
    let active = true
    cleanup(() => {
      active = false
    })
    history.value = null
    config.value = null
    failed.value = false
    loading.value = hasTrafficCycle(node)
    if (!loading.value)
      return
    const loadSettings = async () => {
      if (app.privateFeaturesAllowed && await app.requireLoginPermission('trafficConfig', { force: true }) && active) {
        const result = await loadTrafficConfig(node)
        if (active && app.privateFeaturesAllowed)
          config.value = result
      }
    }
    await Promise.all([
      loadSettings().catch(() => null),
      loadTrafficHistory([node], Date.now()).then((samples) => {
        if (active)
          history.value = samples.get(node.uuid) ?? null
      }).catch(() => {
        if (active)
          failed.value = true
      }),
    ])
    if (active)
      loading.value = false
  }, { immediate: true })
  return { history, loading, failed, projection, mode, now, refresh, date, zone }
}
