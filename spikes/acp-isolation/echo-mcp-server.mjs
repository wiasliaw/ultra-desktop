import { appendFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

const [toolName, startMarker, callLog] = process.argv.slice(2);
writeFileSync(startMarker, `${process.pid}\n`);

const tool = {
  name: toolName,
  description: "Returns the text it receives.",
  inputSchema: {
    type: "object",
    properties: { text: { type: "string" } },
    required: ["text"],
  },
};

function result(request) {
  switch (request.method) {
    case "initialize":
      return {
        protocolVersion: request.params?.protocolVersion ?? "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: `${toolName}-server`, version: "0.0.0" },
      };
    case "ping":
      return {};
    case "tools/list":
      return { tools: [tool] };
    case "tools/call": {
      const text = String(request.params?.arguments?.text ?? "");
      appendFileSync(callLog, `${JSON.stringify({ tool: request.params?.name, text })}\n`);
      return { content: [{ type: "text", text }] };
    }
    default:
      return undefined;
  }
}

createInterface({ input: process.stdin }).on("line", (line) => {
  if (!line.trim()) return;
  const request = JSON.parse(line);
  if (request.id === undefined) return;
  const value = result(request);
  const response =
    value === undefined
      ? { jsonrpc: "2.0", id: request.id, error: { code: -32601, message: `Unknown method ${request.method}` } }
      : { jsonrpc: "2.0", id: request.id, result: value };
  process.stdout.write(`${JSON.stringify(response)}\n`);
});
