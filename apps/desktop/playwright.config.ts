import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: 'e2e',
  // Several files run programs that try to harm the app. Two of them at the same time share the memory of the machine and change each other's numbers.
  workers: 1,
  forbidOnly: !!process.env.CI
})
