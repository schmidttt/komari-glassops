import type { Availability, Outage } from '@/utils/availability'
import { ref, shallowRef, watch } from 'vue'
import { availabilityError, loadAvailability, loadOutages } from '@/services/availability.service'
import { useAppStore } from '@/stores/app'

export function useAvailability(uuid: string) {
  const app = useAppStore()
  const revision = ref(0)
  const refresh = () => revision.value++
  const loading = ref(false)
  const summary = shallowRef<Availability | null>(null)
  const entries = shallowRef<Outage[]>([])
  const error = ref('')
  const eventError = ref('')
  watch([revision, () => app.privateFeaturesAllowed], async ([attempt, loggedIn], _, cleanup) => {
    let active = true
    cleanup(() => {
      active = false
    })
    loading.value = true
    error.value = ''
    eventError.value = ''
    entries.value = []
    summary.value = null
    try {
      const result = await loadAvailability(uuid, attempt > 0)
      if (!active)
        return
      summary.value = result
      if (loggedIn && result.count && await app.requireLoginPermission('availabilityEvents', { force: true }) && active) {
        const events = await loadOutages(uuid, result)
        if (active && app.privateFeaturesAllowed)
          entries.value = events
      }
    }
    catch (e) {
      if (active) {
        if (summary.value)
          eventError.value = availabilityError(e)
        else
          error.value = availabilityError(e)
      }
    }
    finally {
      if (active)
        loading.value = false
    }
  }, { immediate: true })
  return { summary, entries, error, eventError, loading, refresh }
}
