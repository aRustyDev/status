import { defineConfig, devices } from '@playwright/test'
import base from './playwright.config'

export default defineConfig(base, {
  testDir: '.',
  testMatch: ['e2e/auth.setup.ts', 'compatibility/node.spec.ts'],
  projects: [
    { name: 'setup', testMatch: /auth\.setup\.ts/ },
    { name: 'chromium', testMatch: /node\.spec\.ts/, use: { ...devices['Desktop Chrome'] }, dependencies: ['setup'] },
  ],
})
