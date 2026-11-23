import { defineConfig, devices } from '@playwright/test';

if (!process.env.HMI_LIVE_URL || !process.env.HMI_LIVE_STORAGE_STATE) {
  throw new Error('Kiểm thử HMI thật cần HMI_LIVE_URL và HMI_LIVE_STORAGE_STATE của phiên đăng nhập thật.');
}

export default defineConfig({
  testDir: './test/ros-live',
  timeout: 30_000,
  retries: 0,
  workers: 1,
  outputDir: 'test-results',
  use: {
    baseURL: process.env.HMI_LIVE_URL,
    storageState: process.env.HMI_LIVE_STORAGE_STATE,
    trace: 'off',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
