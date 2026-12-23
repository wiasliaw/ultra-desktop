;(() => {
  const host = window.parent
  const pending = new Map()
  let nextRequestId = 0

  const post = (message) => host.postMessage({ ultraArtifact: true, ...message }, '*')

  const parseJson = (text) => {
    try {
      return JSON.parse(text)
    } catch {
      return undefined
    }
  }

  const toResult = (raw) => {
    const text = (raw.content ?? [])
      .filter((block) => block.type === 'text')
      .map((block) => block.text)
      .join('\n')
    if (raw.isError) throw Object.assign(new Error(text || 'The tool reported an error'), { result: raw })
    return { text, data: raw.structuredContent ?? parseJson(text), raw }
  }

  window.addEventListener('message', (event) => {
    if (event.source !== host) return
    const message = event.data
    if (!message || message.ultraHost !== true || message.type !== 'tool-result') return
    const request = pending.get(message.requestId)
    if (!request) return
    pending.delete(message.requestId)
    if (message.ok) request.resolve(message.result)
    else request.reject(new Error(message.message))
  })

  const describe = (problem) => {
    if (problem instanceof Error) return problem.message
    return problem === undefined || problem === null ? '' : String(problem)
  }
  window.addEventListener('error', (event) => post({ type: 'error', message: describe(event.error ?? event.message) }))
  window.addEventListener('unhandledrejection', (event) => post({ type: 'error', message: describe(event.reason) }))

  // A form in an artifact never navigates: its handler calls a tool instead.
  document.addEventListener('submit', (event) => event.preventDefault())

  // The frame has nowhere to go: a link that navigates only replaces the
  // artifact with an error page.
  document.addEventListener('click', (event) => {
    const link = event.target instanceof Element ? event.target.closest('a[href]') : null
    if (link && !link.getAttribute('href').startsWith('#')) event.preventDefault()
  })

  // The page shows once its own scripts ran, so a control never appears
  // before its handler exists.
  document.addEventListener('DOMContentLoaded', () => document.documentElement.classList.add('ultra-ready'))

  window.ultra = Object.freeze({
    callTool(connector, tool, args = {}) {
      return new Promise((resolve, reject) => {
        const requestId = ++nextRequestId
        pending.set(requestId, { resolve, reject })
        post({ type: 'call-tool', requestId, connector: String(connector), tool: String(tool), args })
      }).then(toResult)
    }
  })
})()
