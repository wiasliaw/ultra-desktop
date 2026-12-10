import { McpServer } from '@modelcontextprotocol/server'
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'

export function createEchoServer(name: string): McpServer {
  const server = new McpServer({ name, version: '0.0.0' })
  server.registerTool('echo', { inputSchema: z.object({ text: z.string() }) }, ({ text }) => ({
    content: [{ type: 'text', text: `${name} echo: ${text}` }]
  }))
  return server
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await createEchoServer('stdio-server').connect(new StdioServerTransport())
}
