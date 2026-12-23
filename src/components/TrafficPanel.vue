<script setup lang="ts">
import type { NodeData } from '@/stores/nodes'
import { Icon } from '@iconify/vue'
import { computed } from 'vue'
import { Button } from '@/components/ui/button'
import { CardX } from '@/components/ui/card-x'
import { ProgressThin } from '@/components/ui/progress-thin'
import { useTrafficCycle } from '@/composables/useTrafficCycle'
import { useAppStore } from '@/stores/app'
import { formatBytesWithConfig } from '@/utils/helper'
import { hasTrafficCycle } from '@/utils/nodeMetricsHelper'
import { quotaRules } from '@/utils/trafficCycle'

const props = defineProps<{ node: NodeData }>()
const app = useAppStore()
const { projection: bill, now, date, zone, mode, history, failed, refresh, loading } = useTrafficCycle(props.node)
const bytes = (value: number) => formatBytesWithConfig(value, app.byteDecimals)
const usageReady = computed(() => Boolean(props.node.time)
  && [props.node.net_total_up, props.node.net_total_down, props.node.traffic_limit].every(value => Number.isFinite(value) && value >= 0)
  && (!hasTrafficCycle(props.node) || Boolean(bill.value.cycle)))
const percent = computed(() => usageReady.value && props.node.traffic_limit > 0 ? bill.value.used * 100 / props.node.traffic_limit : null)
const timeLeft = computed(() => {
  if (!bill.value.cycle)
    return ''
  const hours = (bill.value.cycle.end - now.value) / 3600000
  return hours < 24 ? `剩余 ${Math.ceil(hours)} 小时` : `剩余 ${(hours / 24).toFixed(1)} 天`
})
</script>

<template>
  <section aria-label="流量账期" class="grid min-w-0 gap-4 lg:grid-cols-[3fr_2fr]">
    <CardX class="min-w-0 rounded-xl border-white/10 bg-card/45 backdrop-blur-xl" content-class="space-y-4">
      <div class="flex flex-wrap items-center gap-2 text-sm">
        <Icon icon="tabler:arrows-transfer-up-down" class="text-primary" />
        <h2 class="font-semibold">
          {{ mode }}
        </h2>
        <span class="text-xs text-muted-foreground">{{ quotaRules[node.traffic_limit_type] }}</span>
        <span v-if="node.traffic_calibrated" class="ml-auto rounded-md bg-primary/10 px-2 py-1 text-xs text-primary">已校准</span>
      </div>
      <div v-if="usageReady" class="space-y-3 tabular-nums">
        <div class="flex flex-wrap items-baseline gap-x-2 gap-y-1">
          <strong class="text-2xl font-semibold tracking-tight">{{ bytes(bill.used) }}</strong>
          <span class="text-sm text-muted-foreground">/ {{ node.traffic_limit > 0 ? bytes(node.traffic_limit) : '不限量' }}</span>
          <span v-if="percent !== null" class="ml-auto text-sm font-semibold" :class="bill.risk ? 'text-destructive' : 'text-foreground'">{{ percent.toFixed(1) }}%</span>
        </div>
        <ProgressThin v-if="percent !== null" :percentage="percent" :height="7" :status="percent >= 100 ? 'error' : (bill.risk || percent >= app.homeTrafficWarningThreshold) ? 'warning' : 'default'" />
        <dl class="grid grid-cols-2 gap-3 text-sm sm:grid-cols-3">
          <div>
            <dt class="text-xs text-muted-foreground">
              上传
            </dt><dd class="mt-1">
              {{ bytes(node.net_total_up) }}
            </dd>
          </div>
          <div>
            <dt class="text-xs text-muted-foreground">
              下载
            </dt><dd class="mt-1">
              {{ bytes(node.net_total_down) }}
            </dd>
          </div>
          <div v-if="bill.remaining !== null">
            <dt class="text-xs text-muted-foreground">
              {{ bill.used > node.traffic_limit ? '超出额度' : '剩余额度' }}
            </dt>
            <dd class="mt-1">
              {{ bytes(bill.used > node.traffic_limit ? bill.used - node.traffic_limit : bill.remaining) }}
            </dd>
          </div>
        </dl>
      </div>
      <p v-else class="text-sm text-muted-foreground">
        等待有效的流量与账期数据。
      </p>
      <div v-if="bill.cycle" class="flex flex-wrap justify-between gap-2 border-t border-foreground/10 pt-3 text-xs text-muted-foreground">
        <span>{{ date(bill.cycle.start) }} – {{ date(bill.cycle.end) }} · {{ zone }}</span>
        <span class="font-medium text-foreground">{{ timeLeft }}</span>
      </div>
    </CardX>
    <CardX class="min-w-0 rounded-xl border-white/10 bg-card/45 backdrop-blur-xl" content-class="space-y-3">
      <div class="flex items-center justify-between gap-2">
        <h2 class="text-sm font-semibold">
          用量预测
        </h2>
        <Button v-if="hasTrafficCycle(node)" variant="ghost" size="icon-sm" aria-label="刷新流量历史" :disabled="loading" @click="refresh">
          <Icon icon="tabler:refresh" :class="{ 'animate-spin': loading }" />
        </Button>
      </div>
      <p aria-live="polite" class="font-semibold" :class="bill.risk ? 'text-destructive' : ''">
        {{ loading ? '正在读取近期用量…' : failed && !bill.risk ? '历史数据暂不可用' : bill.reason }}
      </p>
      <p v-if="bill.exhaustAt" class="text-sm">
        预计用尽时间 {{ date(bill.exhaustAt) }} · {{ zone }}
      </p>
      <p v-if="bill.daily !== null" class="text-sm tabular-nums">
        日均 {{ bytes(bill.daily) }}
      </p>
      <div v-if="hasTrafficCycle(node) && node.traffic_limit > 0" class="space-y-1 text-xs leading-relaxed text-muted-foreground">
        <p v-if="history">
          有效样本 {{ (history.observed / 3600000).toFixed(1) }} 小时 · 覆盖 {{ (history.coverage * 100).toFixed(1) }}%
        </p>
        <p>按本期最近 7 天的上传和下载增量估算，至少需 24 小时样本且覆盖达 80%。</p>
      </div>
    </CardX>
  </section>
</template>
