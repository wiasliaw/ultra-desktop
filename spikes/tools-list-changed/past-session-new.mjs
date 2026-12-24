import { query } from "@anthropic-ai/claude-agent-sdk";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { withAdapterSession } from "./adapter-session.mjs";
import { cleanEnv, emptyHome, findClaude, sessionOptions, startResults } from "./claude.mjs";
import { createLog } from "./log.mjs";
import { startLoggingProxy } from "./logging-proxy.mjs";
import { SERVER_NAME, startKeptHandler } from "./servers.mjs";

const FLAG = "--past-session-new";
const WAIT_MS = 5_000;

async function startServer(tools, log, label) {
  const server = await startKeptHandler(tools);
  const proxy = await startLoggingProxy(server.url, log, label);
  return {
    url: proxy.url,
    notify: server.notify,
    close() {
      proxy.close();
      server.close();
    },
  };
}

/** Candidate D: ACP `session/resume` of the live session with one more MCP server and its permission rule. */
async function resumeWithMoreServers(claude, dir) {
  console.log("\n== resume: session/resume with a longer server list");
  const log = createLog();
  const first = await startServer(["add"], log, "first#");
  const second = await startServer(["list"], log, "second#");
  const entry = (name, { url }) => ({ type: "http", name, url, headers: [] });
  try {
    const session = { claude, ...emptyHome(claude, dir), mcpServers: [entry("first", first)], stderrPath: join(dir, "adapter-stderr.log") };
    await withAdapterSession(session, async ({ resumeWith }) => {
      await sleep(WAIT_MS);
      log.spike("ACP session/resume with the servers first and second");
      await resumeWith([entry("first", first), entry("second", second)]);
      log.spike("session/resume answered");
      await sleep(WAIT_MS);
    });
    return { firstLists: log.listRequests("first#"), secondLists: log.listRequests("second#") };
  } finally {
    first.close();
    second.close();
  }
}

/** Control requests on a query that never gets a user message: `mcp_status`, `list_permission_rules`, `mcp_call`. */
async function controlRequests(claude, dir, allowed) {
  console.log(`\n== control, ${allowed ? "with" : "without"} the rule mcp__${SERVER_NAME}`);
  const log = createLog();
  const tools = ["notes__add"];
  const server = await startServer(tools, log, "#");
  const { home, cwd } = emptyHome(claude, dir);
  const asked = [];
  const abortController = new AbortController();
  const noMessage = (async function* () {
    await new Promise((resolve) => abortController.signal.addEventListener("abort", resolve, { once: true }));
  })();
  const session = query({
    prompt: noMessage,
    options: {
      ...sessionOptions(allowed ? [SERVER_NAME] : []),
      abortController,
      cwd,
      env: cleanEnv(home),
      pathToClaudeCodeExecutable: claude,
      mcpServers: { [SERVER_NAME]: { type: "http", url: server.url } },
      canUseTool: async (name) => {
        asked.push(name);
        return { behavior: "deny", message: "The spike denies each question." };
      },
    },
  });
  const heldTools = async () => (await session.mcpServerStatus()).find(({ name }) => name === SERVER_NAME)?.tools?.map(({ name }) => name);
  try {
    await session.initializationResult();
    await sleep(WAIT_MS);
    const before = await heldTools();
    tools.push("tasks__list");
    log.spike("add the tool tasks__list, send notifications/tools/list_changed");
    server.notify();
    await sleep(WAIT_MS);
    const after = await heldTools();
    const { state } = await session.listPermissionRules();
    log.spike("mcp_call of the tool that appeared after the start, with check_permissions");
    const call = await session.request({ subtype: "mcp_call", tool: `mcp__${SERVER_NAME}__tasks__list`, arguments: {}, check_permissions: true }).then(
      ({ response }) => ({ answered: response }),
      (error) => ({ refused: error.message }),
    );
    return { before, after, rules: state.rules, asked, call };
  } finally {
    abortController.abort();
    session.close();
    server.close();
  }
}

if (process.argv[2] !== FLAG) {
  console.error(`This script goes past ACP session/new. It sends no prompt. Run it with ${FLAG} only when the product owner agreed to it.`);
  process.exit(1);
}
const claude = findClaude();
const root = startResults(claude);
const results = {
  resume: await resumeWithMoreServers(claude, join(root, "resume")),
  withRule: await controlRequests(claude, join(root, "with-rule"), true),
  withoutRule: await controlRequests(claude, join(root, "without-rule"), false),
};
console.log(`\n${JSON.stringify(results, null, 2)}`);
