import { defineConfig } from 'electron-vite'

export default defineConfig({
  main: {
    build: {
      outDir: 'out-e2e',
      rolldownOptions: { input: 'e2e/harness/main.ts' }
    }
  }
})
