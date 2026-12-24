const WITH_FILTER = new Set(["subscriptions/listen", "notifications/subscriptions/acknowledged"]);

function summary(message) {
  if (message.method === "tools/call") return `tools/call ${message.params?.name}`;
  if (message.method) return WITH_FILTER.has(message.method) ? `${message.method} ${JSON.stringify(message.params?.notifications)}` : message.method;
  if (message.error) return `error ${message.error.code} ${message.error.message}`;
  const { tools, capabilities, protocolVersion, supportedVersions } = message.result ?? {};
  if (tools) return `result tools=[${tools.map((tool) => tool.name).join(", ")}]`;
  if (capabilities) return `result capabilities=${JSON.stringify(capabilities)} version=${JSON.stringify(protocolVersion ?? supportedVersions)}`;
  return "result";
}

/** Prints one line for each event, with the time since the log started. */
export function createLog() {
  const start = performance.now();
  const events = [];
  const add = (source, text) => {
    const event = { ms: Math.round(performance.now() - start), source, text };
    events.push(event);
    console.log(`${String(event.ms).padStart(7)} ms  ${source.padEnd(6)}  ${text}`);
  };
  return {
    events,
    spike: (text) => add("spike", text),
    request(id, { method, headers }, body) {
      const messages = body ? [JSON.parse(body)].flat() : [];
      const version = headers["mcp-protocol-version"] ? ` [${headers["mcp-protocol-version"]}]` : "";
      add("client", `${id} ${method} ${messages.map(summary).join(" + ") || "(no body)"}${version}`);
    },
    response(id, status, isStream) {
      if (status !== 200) add("server", `${id} HTTP ${status}`);
      else if (isStream) add("server", `${id} HTTP 200, stream open`);
    },
    message: (id, message) => add("server", `${id} ${summary(message)}`),
    closed: (id) => add("client", `${id} closed the stream`),
    listRequests: (label = "#") => events.filter(({ source, text }) => source === "client" && text.startsWith(label) && text.includes(" tools/list")).length,
  };
}
