import { expect, onTestFinished, vi } from 'vitest'
import { createMcpGateway } from '../gateway.ts'
import type { SecretStore } from '../secret-store.ts'
import type { Connector, ConnectorListStore, McpGateway } from '../types.ts'
import { startFakeMcpServer, type FakeMcpServer } from './fake-mcp-server.ts'
import { followAuthorizationRedirect, type FakeOAuthServer } from './fake-oauth-server.ts'

export const noteTools = [
  { name: 'list_notes', description: 'List notes', readOnly: true, handler: () => ['first note'] },
  { name: 'create_note', description: 'Create a note', readOnly: false }
]

export function createFixture(options: { readonly reservedIds?: readonly string[] } = {}) {
  const secrets = new Map<string, string>()
  const disk = { connectors: '[]' }
  const outputs: string[] = []
  const bearerTokens: string[] = []
  const servers: FakeOAuthServer[] = []
  const clock = { now: Date.now() }
  const openBrowser = vi.fn(followAuthorizationRedirect)

  const secretStore: SecretStore = {
    get: async (key) => secrets.get(key),
    set: async (key, value) => {
      secrets.set(key, value)
    },
    delete: async (key) => {
      secrets.delete(key)
    }
  }
  const connectorStore: ConnectorListStore = {
    load: async () => JSON.parse(disk.connectors) as Connector[],
    save: async (connectors) => {
      disk.connectors = JSON.stringify(connectors)
    }
  }
  const record = (value: unknown) => {
    outputs.push(typeof value === 'string' ? value : (JSON.stringify(value) ?? ''))
  }
  const log = { info: record, warn: record }

  for (const method of ['debug', 'error', 'info', 'log', 'warn'] as const) {
    const spy = vi.spyOn(console, method).mockImplementation((...args: unknown[]) => args.forEach(record))
    onTestFinished(() => spy.mockRestore())
  }

  function createGateway(): McpGateway {
    const gateway = createMcpGateway({
      secretStore,
      connectorStore,
      reservedIds: options.reservedIds,
      openBrowser,
      log,
      now: () => clock.now
    })
    return recordResults(gateway, record)
  }

  async function startServer(name: string, server: Partial<Parameters<typeof startFakeMcpServer>[0]> = {}) {
    const started = await startFakeMcpServer({ name, tools: noteTools, ...server })
    watch(started)
    return started
  }

  function watch(server: FakeOAuthServer): void {
    servers.push(server)
    onTestFinished(() => server.close())
  }

  function issuedSecrets(): string[] {
    const oauth = servers.flatMap(({ tokenResponses, clientSecrets, received }) => [
      ...clientSecrets,
      ...tokenResponses.flatMap((tokens) => [tokens.access_token, tokens.refresh_token]),
      ...received.filter(({ path }) => path === '/token').flatMap(({ body }) => [body.code, body.code_verifier])
    ])
    return [...oauth, ...bearerTokens].filter((secret) => typeof secret === 'string')
  }

  function leakedSecrets(): string[] {
    const text = [...outputs, disk.connectors].join('\n')
    return issuedSecrets().filter((secret) => text.includes(secret))
  }
  onTestFinished(() => expect(leakedSecrets()).toEqual([]))

  return {
    bearerTokens,
    clock,
    connectorStore,
    createGateway,
    disk,
    gateway: createGateway(),
    issuedSecrets,
    leakedSecrets,
    log,
    openBrowser,
    outputs,
    record,
    secrets,
    secretStore,
    startServer,
    watch
  }
}

export async function addConnector(gateway: McpGateway, server: FakeMcpServer): Promise<string> {
  const result = await gateway.add(server.mcpUrl)
  if (!result.ok) throw new Error(`${result.error}: ${result.message}`)
  return result.connector.id
}

function recordResults(gateway: McpGateway, record: (value: unknown) => void): McpGateway {
  return new Proxy(gateway, {
    get(target, property: keyof McpGateway) {
      const method = target[property] as (...args: unknown[]) => unknown
      return (...args: unknown[]) => {
        const returned = method(...args)
        if (returned instanceof Promise) returned.then(record, (error) => record(String(error)))
        return returned
      }
    }
  })
}
