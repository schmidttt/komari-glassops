<script setup lang="ts">
import { Icon } from '@iconify/vue'
import { computed } from 'vue'
import { Button } from '@/components/ui/button'
import { CardX } from '@/components/ui/card-x'
import { useAvailability } from '@/composables/useAvailability'
import { useAppStore } from '@/stores/app'
import { durationText, WINDOW_SECONDS } from '@/utils/availability'

const props = defineProps<{ uuid: string }>()
const app = useAppStore()
const { summary, entries, error, eventError, loading, refresh } = useAvailability(props.uuid)
const formatter = new Intl.DateTimeFormat('zh-CN', {
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
})
const percent = computed(() => {
  const info = summary.value
  if (info?.uptime == null)
    return '—'
  if (info.uptime === 1 && info.offline > 0)
    return '>99.99%'
  return `${(info.uptime * 100).toFixed(2)}%`
})
</script>

<template>
  <section aria-label="Agent 在线率" class="min-w-0 space-y-4">
    <CardX class="rounded-xl border-white/10 bg-card/45 backdrop-blur-xl" content-class="space-y-4">
      <div class="flex flex-wrap items-center gap-2">
        <Icon icon="tabler:clock-check" class="text-primary" />
        <h2 class="text-sm font-semibold">
          Agent 在线率 · 近 30 天
        </h2>
        <Button variant="ghost" size="sm" class="ml-auto" :disabled="loading" @click="refresh">
          <Icon icon="tabler:refresh" :class="{ 'animate-spin': loading }" />
          {{ error || eventError ? '重试' : '刷新' }}
        </Button>
      </div>
      <p v-if="error" role="status" class="text-sm text-muted-foreground">
        {{ error }}
      </p>
      <p v-else-if="!summary" role="status" class="text-sm text-muted-foreground">
        正在读取观测记录…
      </p>
      <template v-else>
        <dl class="grid grid-cols-2 gap-4 tabular-nums md:grid-cols-4">
          <div>
            <dt class="text-xs text-muted-foreground">
              观测期在线率
            </dt>
            <dd class="mt-1 text-xl font-semibold tracking-tight">
              {{ percent }}
            </dd>
          </div>
          <div>
            <dt class="text-xs text-muted-foreground">
              有效观测
            </dt>
            <dd class="mt-1 text-lg font-semibold">
              {{ durationText(summary.observed) }}
            </dd>
          </div>
          <div>
            <dt class="text-xs text-muted-foreground">
              确认断连
            </dt>
            <dd class="mt-1 text-lg font-semibold">
              {{ summary.observed ? `${summary.count} 次` : '—' }}
            </dd>
          </div>
          <div>
            <dt class="text-xs text-muted-foreground">
              累计离线
            </dt>
            <dd class="mt-1 text-lg font-semibold">
              {{ summary.observed ? durationText(summary.offline) : '—' }}
            </dd>
          </div>
        </dl>
        <div class="space-y-2 text-xs text-muted-foreground">
          <div class="flex h-2 overflow-hidden rounded-full bg-foreground/10" aria-hidden="true">
            <div class="bg-emerald-500/80" :style="{ width: `${(summary.observed - summary.offline) / WINDOW_SECONDS * 100}%` }" />
            <div class="bg-destructive/80" :style="{ width: `${summary.offline / WINDOW_SECONDS * 100}%` }" />
          </div>
          <div class="flex flex-wrap items-center gap-x-4 gap-y-1">
            <span><span class="mr-1 inline-block size-2 rounded-full bg-emerald-500" />在线</span>
            <span><span class="mr-1 inline-block size-2 rounded-full bg-destructive" />离线</span>
            <span><span class="mr-1 inline-block size-2 rounded-full bg-foreground/20" />未观测 {{ durationText(WINDOW_SECONDS - summary.observed) }}</span>
          </div>
          <p v-if="summary.uptime === null">
            有效观测不足 24 小时，暂不计算在线率。
          </p>
          <p>统计截至 {{ formatter.format(Date.parse(summary.to)) }}（本地时间）。仅统计 Agent 连接。未观测时段不参与计算，Ping 丢包单独展示在延迟页。</p>
        </div>
      </template>
    </CardX>
    <CardX v-if="summary && summary.observed" class="rounded-xl border-white/10 bg-card/45 backdrop-blur-xl" title="断连与恢复" content-class="text-sm">
      <p v-if="!app.privateFeaturesAllowed" class="text-muted-foreground">
        登录管理员账号后可查看事件明细。
      </p>
      <p v-else-if="eventError" class="text-muted-foreground">
        {{ eventError }}
      </p>
      <p v-else-if="loading" class="text-muted-foreground">
        正在核对断连记录…
      </p>
      <p v-else-if="!summary.count" class="text-muted-foreground">
        观测期间未记录到断连。
      </p>
      <div v-else class="space-y-2">
        <p class="text-xs text-muted-foreground">
          本地时间 · 从最近 100 条连接事件中匹配，跨观测会话不推算时长。
        </p>
        <p v-if="entries.length < summary.count" class="text-xs text-muted-foreground">
          部分断连起点不在返回的事件范围内。
        </p>
        <ol class="max-h-96 divide-y divide-foreground/10 overflow-auto">
          <li v-for="item in entries" :key="item.start" class="flex flex-wrap items-center justify-between gap-2 py-3 tabular-nums">
            <span>{{ formatter.format(item.start) }} 断连</span>
            <template v-if="item.end">
              <span>{{ formatter.format(item.end) }} 恢复</span>
              <span class="font-medium">{{ durationText((item.end - item.start) / 1000) }}</span>
            </template>
            <span v-else-if="item.status === 'ongoing'" class="text-destructive">尚未恢复 · {{ durationText((Date.parse(summary.to) - item.start) / 1000) }}</span>
            <span v-else class="text-muted-foreground">观测中断，恢复时间未知</span>
          </li>
        </ol>
      </div>
    </CardX>
  </section>
</template>
