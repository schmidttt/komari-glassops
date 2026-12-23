import type { Page } from '@playwright/test'
import { expect, test } from '@playwright/test'
import { installKomariFixture } from './fixtures/komari'

const uuid = '00000000-0000-4000-8000-000000000001'
const path = `/instance/${uuid}`
const now = Date.parse('2026-07-25T12:00:00Z')
const ago = (hours: number) => new Date(now - hours * 3600000).toISOString()
const api = '**/api/plugin/availability-history/v1/'
const summary = {
  schemaVersion: 1,
  windowStart: ago(720),
  windowEnd: ago(0),
  nodes: [{ uuid, currentState: 'online', observableSeconds: 864000, onlineSeconds: 863400, offlineSeconds: 600, unobservedSeconds: 1728000, uptimeRatio: 0.9993, outageCount: 1 }],
}
const GiB = 1024 ** 3

async function install(page: Page, loggedIn: boolean) {
  await installKomariFixture(page, {
    backendVersion: '1.7.0',
    loggedIn,
    hideEarth: true,
    dark: loggedIn,
    disablePageAnimation: !loggedIn,
    firstNodeTrafficLimit: 150 * GiB,
    firstNodeStatus: { uptime: 2, traffic_cycle_mode: 'monthly', traffic_cycle_start: ago(240), traffic_cycle_end: ago(-144), traffic_calibrated: true },
  })
  const calls: string[] = []
  await page.route('**/api/rpc2**', async (route) => {
    const { id, method, params } = route.request().postDataJSON()
    calls.push(method)
    if (method === 'admin:getClientTraffic') {
      expect(params.uuid).toBe(uuid)
      return route.fulfill({ json: { id, jsonrpc: '2.0', result: {
        uuid,
        mode: 'monthly',
        reset_day: 15,
        timezone: 'Asia/Tokyo',
        has_baseline: true,
        cycle_start_at: ago(240),
        cycle_end_at: ago(-144),
      } } })
    }
    if (method !== 'public:queryMetrics' || params.aggregation !== 'sum')
      return route.fallback()
    calls.push('forecast')
    expect(params.entity_ids).toEqual([uuid])
    expect(params.metric_keys).toEqual(['traffic.up', 'traffic.down'])
    const series = params.metric_keys.map((key: string) => ({
      entity_id: uuid,
      metric_key: key,
      downsampled: true,
      downsample_algorithm: 'sum',
      interval_seconds: 3600,
      points: Array.from({ length: 168 }, (_, i) => ({ time: ago(i + 1), value: GiB / 4, count: 100 })),
    }))
    return route.fulfill({ json: { id, jsonrpc: '2.0', result: { series } } })
  })
  await page.route(`${api}summary**`, (route) => {
    calls.push('summary')
    expect(new URL(route.request().url()).searchParams.get('uuids')).toBe(uuid)
    return route.fulfill({ json: summary })
  })
  await page.route(`${api}events**`, (route) => {
    calls.push('events')
    expect(new URL(route.request().url()).searchParams.get('uuid')).toBe(uuid)
    return route.fulfill({ json: { schemaVersion: 1, events: ['offline', 'online'].map((state, index) => ({
      nodeUuid: uuid,
      type: 'node_state',
      sessionId: 'a',
      state,
      at: ago(1 - index / 6),
    })) } })
  })
  return calls
}

for (const loggedIn of [true, false]) {
  test(`${loggedIn ? 'administrator desktop' : 'guest mobile'} reads ledger and event coverage on demand`, async ({ page }) => {
    const width = loggedIn ? 1440 : 390
    await page.setViewportSize({ width, height: 960 })
    const calls = await install(page, loggedIn)
    await page.goto(path)
    await expect(page.getByRole('tab', { name: '延迟', exact: true })).toBeVisible()
    expect(calls).not.toContain('forecast')
    expect(calls).not.toContain('summary')
    await page.getByRole('tab', { name: '流量', exact: true }).click()
    const bill = page.getByRole('region', { name: '流量账期' })
    await expect(bill).toContainText('已校准')
    await expect(bill).toContainText('预计重置前用尽')
    await expect(bill).toContainText('71.3%')
    await expect(bill).toContainText(loggedIn ? 'Asia/Tokyo' : 'Asia/Shanghai')
    expect(calls.includes('admin:getClientTraffic')).toBe(loggedIn)
    expect(calls).not.toContain('summary')
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    await bill.screenshot({ path: test.info().outputPath('billing.png') })
    await page.getByRole('tab', { name: '在线率', exact: true }).click()
    const panel = page.getByRole('region', { name: 'Agent 在线率' })
    await expect(panel).toContainText('99.93%')
    await expect(panel).toContainText('10 天')
    await expect(panel).toContainText(loggedIn ? '恢复' : '登录管理员账号')
    if (loggedIn)
      await expect(panel.getByRole('listitem')).toContainText('10 分 0 秒')
    expect(calls.includes('events')).toBe(loggedIn)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    await panel.screenshot({ path: test.info().outputPath('availability.png') })
    await page.getByRole('button', { name: '返回首页' }).click()
    await expect(page.getByRole('heading', { name: 'Komari Visual Lab' })).toBeVisible()
  })
}

test('legacy backend, missing plugin and retry keep public detail usable', async ({ page }) => {
  await installKomariFixture(page, { hideEarth: true, backendVersion: '1.6.2' })
  let attempts = 0
  await page.route(`${api}summary**`, route => ++attempts === 1 ? route.fulfill({ status: 404 }) : route.fulfill({ json: summary }))
  await page.goto(path)
  await page.getByRole('tab', { name: '流量', exact: true }).click()
  await expect(page.getByText(/未提供服务端账期/)).toBeVisible()
  await page.getByRole('tab', { name: '在线率', exact: true }).click()
  await expect(page.getByText(/未检测到可用/)).toBeVisible()
  await page.getByRole('button', { name: '重试', exact: true }).click()
  await expect(page.getByText('99.93%')).toBeVisible()
  await page.getByRole('button', { name: '下一个节点' }).click()
  await expect(page.getByRole('tab', { name: '延迟', exact: true })).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByText('99.93%')).toHaveCount(0)
})

test('session expiry hides events but retains public summary', async ({ page }) => {
  const calls = await install(page, true)
  await page.goto(path)
  await expect(page.getByRole('tab', { name: '在线率', exact: true })).toBeVisible()
  await page.route('**/api/me', route => route.fulfill({ json: { logged_in: false } }))
  await page.getByRole('tab', { name: '在线率', exact: true }).click()
  await expect(page.getByText(/登录管理员账号/)).toBeVisible()
  await expect(page.getByText('99.93%')).toBeVisible()
  expect(calls).not.toContain('events')
})

test('health report reuses the forecast in one batch and never downloads plugin data', async ({ page }) => {
  const calls = await install(page, true)
  await page.goto('/')
  await page.getByRole('button', { name: '显示高级工具' }).click()
  await page.getByRole('button', { name: /^健康/ }).click()
  expect(calls).not.toContain('forecast')
  await page.getByRole('button', { name: '生成摘要' }).click()
  await expect(page.getByText(/主控-洛杉矶 流量预计重置前用尽/)).toBeVisible()
  expect(calls.filter(method => method === 'forecast')).toHaveLength(1)
  expect(calls).not.toContain('summary')
  expect(calls).not.toContain('events')
})
