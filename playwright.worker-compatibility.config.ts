import { defineConfig } from '@playwright/test'
import base from './apps/board/playwright.config'

export default defineConfig(base, {
  testDir: './compatibility',
  testMatch: 'worker.spec.ts',
})
