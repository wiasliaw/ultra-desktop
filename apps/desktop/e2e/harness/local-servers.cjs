// Runs local servers in the way of the app, for a script that `electron -r`
// loads into it: the agent stores a server, the user approves it, and the
// service runs it.
const { app } = require('electron')
const { createRequire } = require('node:module')

function open() {
  const { localServers } = createRequire(`${app.getAppPath()}/`)('./out/main/index.js')
  const versionOf = async (id) => {
    const server = await localServers.read(id)
    if (!server.ok) throw new Error(server.error.kind)
    return server.value.version
  }
  return { localServers, versionOf }
}

/** Stores a server that waits for its approval. */
async function create(name, code) {
  const { localServers } = open()
  const tools = [...code.matchAll(/ultra\.addTool\('([^']+)'/g)].map(([, tool]) => ({ name: tool, description: 'A test tool.', inputSchema: { type: 'object' }, readOnly: false }))
  const { isError, content } = await localServers.hostTools.find((tool) => tool.name === 'server_create').handler({ name, description: 'A test server.', tools, code })
  if (isError) throw new Error(content[0].text)
  return JSON.parse(content[0].text).id
}

/** Resolves when the program runs. */
async function approve(id) {
  const { localServers, versionOf } = open()
  const approved = await localServers.approve(id, { version: await versionOf(id), upstreamUrls: {} })
  if (!approved.ok || approved.value.state !== 'running') throw new Error(JSON.stringify(approved))
}

/** Parses the answer here, because the programs of these scripts give small ones. */
async function call(id, tool, args) {
  const { localServers, versionOf } = open()
  const result = await localServers.callTool(id, { tool, args: JSON.stringify(args ?? {}), version: await versionOf(id) })
  return result.ok ? { ok: true, value: JSON.parse(result.json) } : result
}

module.exports = { create, approve, call }
