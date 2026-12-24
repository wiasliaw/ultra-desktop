import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { withAdapterSession } from "./adapter-session.mjs";
import { emptyHome, findClaude, startResults } from "./claude.mjs";
import { createLog } from "./log.mjs";
import { startLoggingProxy } from "./logging-proxy.mjs";
import { SERVER_NAME, startAppEndpoint, startHandshakeServer, startKeptHandler } from "./servers.mjs";

const QUIET_MS = 10_000;
const CONNECT_MS = 30_000;

const SCENARIOS = {
  "kept-handler": { title: "MCP revision 2026-07-28, one handler for the whole session", start: startKeptHandler },
  handshake: { title: "a server that knows only the handshake from before revision 2026-07-28", start: startHandshakeServer },
  "app-endpoint": { title: "the agent endpoint of the app, unchanged", start: startAppEndpoint },
};

async function measure(name, claude, root) {
  const { title, start } = SCENARIOS[name];
  console.log(`\n== ${name}: ${title}`);
  const dir = join(root, name);
  const { home, cwd } = emptyHome(claude, dir);
  const log = createLog();
  const tools = [];
  const server = await start(tools);
  const proxy = await startLoggingProxy(server.url, log);
  /** Runs `act`, waits, and returns the number of `tools/list` requests that arrived in that time. */
  const listsAfter = async (text, act) => {
    const before = log.listRequests();
    log.spike(text);
    await act?.();
    await sleep(QUIET_MS);
    return log.listRequests() - before;
  };
  const result = { connected: false };
  try {
    const mcpServers = [{ type: "http", name: SERVER_NAME, url: proxy.url, headers: server.headers }];
    log.spike("ACP initialize and session/new");
    await withAdapterSession({ claude, home, cwd, mcpServers, stderrPath: join(dir, "adapter-stderr.log") }, async () => {
      log.spike("session/new answered");
      const deadline = performance.now() + CONNECT_MS;
      while (log.listRequests() === 0 && performance.now() < deadline) await sleep(100);
      result.connected = log.listRequests() > 0;
      if (!result.connected) return;
      result.noChange = await listsAfter("wait, no change");
      result.silentChange = await listsAfter("add the tool notes__add, send no notification", () => void tools.push("notes__add"));
      if (!server.notify) return;
      result.notification = await listsAfter("send notifications/tools/list_changed", server.notify);
      result.secondChange = await listsAfter("replace notes__add with tasks__list, send the notification", () => {
        tools.splice(0, 1, "tasks__list");
        return server.notify();
      });
    });
    log.spike("adapter stopped");
  } finally {
    proxy.close();
    await server.close();
    writeFileSync(join(dir, "requests.json"), `${JSON.stringify(log.events, null, 2)}\n`);
  }
  return result;
}

const names = process.argv.slice(2);
const unknown = names.filter((name) => !Object.hasOwn(SCENARIOS, name));
if (unknown.length > 0) throw new Error(`Unknown scenario: ${unknown.join(", ")}. Scenarios: ${Object.keys(SCENARIOS).join(", ")}`);

const claude = findClaude();
const root = startResults(claude);
const results = {};
for (const name of names.length > 0 ? names : Object.keys(SCENARIOS)) results[name] = await measure(name, claude, root);
console.log(`\ntools/list requests in the ${QUIET_MS / 1000} s after each step`);
console.table(results);
