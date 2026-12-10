import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { execFile } from 'node:child_process'
import { parseArgs } from 'node:util'
import { createMcpGateway, type SecretStore } from '../src/index.ts'

const { values } = parseArgs({
  options: {
    url: { type: 'string', default: 'https://mcp.linear.app/mcp' },
    team: { type: 'string' },
    tool: { type: 'string', default: 'save_issue' }
  }
})
const url = values.url
const team = values.team ?? ''

const entries = new Map<string, string>()
const secretStore: SecretStore = {
  get: async (key) => entries.get(key),
  set: async (key, value) => {
    entries.set(key, value)
  },
  delete: async (key) => {
    entries.delete(key)
  }
}

function storedSecrets(): string[] {
  return [...entries.values()].flatMap((raw) => {
    const { tokens } = JSON.parse(raw) as { tokens: { access_token: string; refresh_token?: string } }
    return [tokens.access_token, tokens.refresh_token ?? ''].filter(Boolean)
  })
}

function print(line: string): void {
  console.log(storedSecrets().reduce((text, secret) => text.replaceAll(secret, '[redacted]'), line))
}

const gateway = createMcpGateway({
  connectors: { linear: { id: 'linear', url, scopes: ['read'] } },
  secretStore,
  openBrowser: (authorizationUrl) =>
    new Promise((resolve, reject) => {
      execFile('open', [authorizationUrl], (error) => (error ? reject(error) : resolve()))
    }),
  log: { info: (message) => print(`[gateway] ${message}`), warn: (message) => print(`[gateway] ${message}`) }
})

print(`Authorizing ${url} with scope "read". Approve the request in the browser.`)
const result = await gateway.connect('linear')
if (!result.ok) {
  print(`Authorization failed: ${result.error}`)
  process.exit(1)
}

const stored = JSON.parse([...entries.values()][0] ?? '{}') as {
  client?: { client_id?: string }
  tokens?: { scope?: string }
}
print(`DCR: ${stored.client?.client_id ? 'success, the server issued a client_id' : 'no client_id stored'}`)
print(`Granted scope: ${stored.tokens?.scope ?? '(the token response has no scope field)'}`)

const client = new Client({ name: 'ultra-desktop-connector-check', version: '0.0.0' })
try {
  await client.connect(
    new StreamableHTTPClientTransport(new URL(url), { authProvider: { token: () => gateway.accessToken('linear') } })
  )
  const { tools } = await client.listTools()
  print(`Tools offered to this token: ${tools.map((tool) => tool.name).join(', ')}`)
  print(`Calling write tool ${values.tool} (team "${team}")`)
  const response = await client.callTool({
    name: values.tool,
    arguments: { title: 'Ultra Desktop read-scope check (delete me)', team }
  })
  print(`Server response: ${JSON.stringify(response, null, 2)}`)
} catch (error) {
  print(`Server response (error): ${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}`)
} finally {
  await client.close()
  await gateway.disconnect('linear')
}
