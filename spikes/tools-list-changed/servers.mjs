import { NodeStreamableHTTPServerTransport, toNodeHandler } from "@modelcontextprotocol/node";
import { createMcpHandler, Server } from "@modelcontextprotocol/server";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { startAgentEndpoint } from "../../packages/mcp-gateway/src/agent-endpoint.ts";

export const SERVER_NAME = "local";

const tool = (name) => ({ name, description: `The spike tool ${name}.`, inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } });

function toolServer(tools) {
  const server = new Server({ name: SERVER_NAME, version: "0.0.0" }, { capabilities: { tools: { listChanged: true } } });
  server.setRequestHandler("tools/list", async () => ({ tools: tools.map(tool) }));
  server.setRequestHandler("tools/call", async ({ params }) => ({ content: [{ type: "text", text: `${params.name} ran` }] }));
  return server;
}

async function listen(handler) {
  const http = createServer((request, response) => {
    handler(request, response).catch((error) => {
      console.error(error);
      response.destroy();
    });
  });
  await new Promise((resolve) => http.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${http.address().port}/mcp`,
    headers: [],
    close: () => {
      http.closeAllConnections();
      http.close();
    },
  };
}

/** One handler for the whole session, so that a notification reaches each open `subscriptions/listen` stream. */
export async function startKeptHandler(tools) {
  const handler = createMcpHandler(() => toolServer(tools), { responseMode: "sse" });
  return { ...(await listen(toNodeHandler(handler))), notify: () => handler.notify.toolsChanged() };
}

/** A server that knows only the handshake from before revision 2026-07-28, with one MCP session for each `initialize`. */
export async function startHandshakeServer(tools) {
  const sessions = new Map();
  const running = await listen(async (request, response) => {
    const sessionId = request.headers["mcp-session-id"];
    if (sessionId) {
      const session = sessions.get(sessionId);
      if (session) await session.transport.handleRequest(request, response);
      else response.writeHead(404).end();
      return;
    }
    const server = toolServer(tools);
    const transport = new NodeStreamableHTTPServerTransport({
      sessionIdGenerator: randomUUID,
      onsessioninitialized: (id) => void sessions.set(id, { server, transport }),
    });
    await server.connect(transport);
    await transport.handleRequest(request, response);
  });
  return { ...running, notify: () => Promise.all([...sessions.values()].map(({ server }) => server.sendToolListChanged())) };
}

/** The endpoint of the app as it is, with a gateway that has one connector. The endpoint has no function that sends a notification. */
export async function startAppEndpoint(tools) {
  const connector = { id: SERVER_NAME, name: "Local", url: "https://connector.invalid/mcp", state: "connected" };
  const gateway = {
    list: async () => [connector],
    listTools: async () => ({ ok: true, value: tools.map(tool) }),
    callTool: async () => ({ ok: true, value: { content: [] } }),
    onChange: () => () => undefined,
  };
  const endpoint = await startAgentEndpoint({
    gateway,
    hostServer: { name: "ultra", tools: [] },
    log: { info: () => undefined, warn: (message) => console.error(message) },
  });
  const { url, headers } = (await endpoint.servers()).find(({ name }) => name === SERVER_NAME);
  return { url, headers, close: endpoint.close };
}
