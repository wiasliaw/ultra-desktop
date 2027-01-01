import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'electron-vite'
import { isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build, type Plugin, type Rolldown } from 'vite'

/** `import code from './file?script'` gives the file and everything that it imports as the text of one classic script. */
const scriptText: Plugin = {
  name: 'script-text',
  enforce: 'pre',
  async load(id) {
    if (!id.endsWith('?script')) return undefined
    const input = id.slice(0, -'?script'.length)
    const result = await build({ configFile: false, logLevel: 'warn', build: { write: false, rolldownOptions: { input, output: { format: 'iife' } } } })
    const [script] = (result as Rolldown.RolldownOutput).output
    // The build of this script is separate, so the watcher does not know its files. The id of a helper of the bundler is not a path.
    for (const module of script.moduleIds.filter(isAbsolute)) this.addWatchFile(module)
    return `export default ${JSON.stringify(script.code)}`
  }
}

export default defineConfig({
  main: { plugins: [scriptText] },
  preload: {
    build: { rolldownOptions: { output: { format: 'cjs' } } }
  },
  renderer: {
    resolve: { alias: { '@': fileURLToPath(new URL('./src/renderer/src', import.meta.url)) } },
    plugins: [react(), tailwindcss()]
  }
})
