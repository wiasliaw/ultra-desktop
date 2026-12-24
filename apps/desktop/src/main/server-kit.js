;(() => {
  const tools = new Map()
  let loadProblem
  window.addEventListener('error', (event) => {
    loadProblem ??= `${event.message} (line ${event.lineno})`
  })

  window.ultra = Object.freeze({
    addTool(name, handler) {
      if (typeof handler !== 'function') throw new TypeError(`The tool ${name} needs a function.`)
      tools.set(String(name), handler)
    },

    loadResult: () => (loadProblem === undefined ? { ok: true } : { ok: false, message: loadProblem }),

    async runTool(name, args) {
      const handler = tools.get(name)
      if (!handler) return { ok: false, message: `This server has no tool ${name}.` }
      try {
        return { ok: true, json: JSON.stringify(await handler(JSON.parse(args))) }
      } catch (error) {
        return { ok: false, message: error instanceof Error ? error.message : String(error) }
      }
    }
  })
})()
