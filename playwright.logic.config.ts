import { defineConfig } from '@playwright/test'
import config from './playwright.config'

// Run the data and package contracts on hosts that cannot bind a preview port.
export default defineConfig({
  ...config,
  webServer: undefined,
  reporter: 'list',
  outputDir: 'test-results/logic',
  grep: /cycle-availability-logic|has pinned resources|selection is exact|free node compatibility|remaining value keeps|aggregation cache|manifest exposes/,
})
