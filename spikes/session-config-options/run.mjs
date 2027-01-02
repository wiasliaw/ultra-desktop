// Prototype P1 of the change rework-app-shell. It is not product code.
// It reads the session config options of the real ACP adapter, sets a model
// and an effort, and times `session/new` and `session/resume`. It sends no
// prompt: `request` refuses every ACP method outside ALLOWED_METHODS.
import { execFileSync, spawn } from "node:child_process";
import { accessSync, constants, createWriteStream, mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { availableParallelism, loadavg, release, tmpdir } from "node:os";
import { delimiter, dirname, join, relative } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..", "..");
const LOG_PATH = join(HERE, "acp-exchange.log");
const ADAPTER = "@agentclientprotocol/claude-agent-acp";
const ADAPTER_MANIFEST = createRequire(join(ROOT, "apps/desktop/package.json")).resolve(`${ADAPTER}/package.json`);
const ADAPTER_ENTRY = join(dirname(ADAPTER_MANIFEST), "dist", "index.js");
const fromGateway = createRequire(join(ROOT, "packages/mcp-gateway/package.json"));
const { createMcpHandler, Server } = fromGateway("@modelcontextprotocol/server");
const { toNodeHandler } = fromGateway("@modelcontextprotocol/node");

const ALLOWED_METHODS = new Set(["initialize", "session/new", "session/set_config_option", "session/resume"]);
const SPAWN_RUNS = 7;
const RESUME_RUNS = 7;
const G2_LIMIT_MS = 2000;


function findClaude() {
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    const candidate = join(dir, "claude");
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      continue;
    }
  }
  throw new Error("claude is not on PATH");
}

/** Only these variables reach the adapter and Claude Code, so no credential and no setting of the caller does. */
function cleanEnv(home) {
  const { PATH, TMPDIR, LANG = "en_US.UTF-8" } = process.env;
  return { PATH, TMPDIR, LANG, HOME: home, DISABLE_AUTOUPDATER: "1" };
}

function assertNoLogin(claude, home) {
  let status;
  try {
    status = execFileSync(claude, ["auth", "status", "--json"], { env: cleanEnv(home), encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch (error) {
    status = error.stdout;
  }
  const loggedIn = JSON.parse(status).loggedIn;
  if (loggedIn !== false) throw new Error("Claude Code has a login under the temporary HOME. The spike stops here.");
  return loggedIn;
}


function openLog() {
  const out = createWriteStream(LOG_PATH);
  let lines = 0;
  return {
    line(label, direction, raw) {
      lines += 1;
      out.write(`${new Date().toISOString()} ${label} ${direction} ${raw}\n`);
    },
    close: () => new Promise((resolve) => out.end(() => resolve(lines))),
  };
}

const SECRET_PATTERNS = [
  /sk-ant-[A-Za-z0-9_-]+/g,
  /\b(?:access|refresh|id)_?token"?\s*[:=]\s*"[^"]+"/gi,
  /\bBearer\s+[A-Za-z0-9._~+/-]+=*/g,
  /"(?:apiKey|api_key|authorization|password|secret)"\s*:\s*"[^"]+"/gi,
  /\b(?:emailAddress|email)"?\s*:\s*"[^"]+"/gi,
  /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
  /"(?:organizationUuid|accountUuid|organization_uuid|account_uuid)"\s*:\s*"[^"]+"/gi,
];

function scanForSecrets(path) {
  const text = readFileSync(path, "utf8");
  return SECRET_PATTERNS.flatMap((pattern) => [...text.matchAll(pattern)].map((match) => match[0]));
}


async function startMcpServer(name) {
  const requests = [];
  const handler = toNodeHandler(
    createMcpHandler(
      () => {
        const server = new Server({ name, version: "0.0.0" }, { capabilities: { tools: {} } });
        server.setRequestHandler("tools/list", async () => ({
          tools: [{ name: "ping", description: `The spike tool of ${name}.`, inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } }],
        }));
        server.setRequestHandler("tools/call", async () => ({ content: [{ type: "text", text: "pong" }] }));
        return server;
      },
      { responseMode: "sse" },
    ),
  );
  const http = createServer((request, response) => {
    requests.push({ at: performance.now(), verb: request.method });
    handler(request, response).catch(() => response.destroy());
  });
  await new Promise((resolve) => http.listen(0, "127.0.0.1", resolve));
  return {
    name,
    acp: { type: "http", name, url: `http://127.0.0.1:${http.address().port}/mcp`, headers: [] },
    requests,
    close: () => {
      http.closeAllConnections();
      http.close();
    },
  };
}

/** The session parameters of the app: `claudeCodeDefinition` in apps/desktop/src/main/agent-definition.ts. */
const sessionParams = (cwd, servers) => ({
  cwd,
  mcpServers: servers.map(({ acp }) => acp),
  _meta: {
    systemPrompt: { append: "You run inside a spike." },
    claudeCode: { options: { tools: [], settingSources: [], strictMcpConfig: true, allowedTools: servers.map(({ name }) => `mcp__${name}`) } },
  },
});


function startAdapter({ label, claude, home, cwd, log }) {
  const spawnedAt = performance.now();
  const child = spawn(process.execPath, [ADAPTER_ENTRY], {
    cwd,
    env: { ...cleanEnv(home), CLAUDE_CODE_EXECUTABLE: claude },
    stdio: ["pipe", "pipe", "pipe"],
    detached: true,
  });
  const stderrLines = [];
  createInterface({ input: child.stderr }).on("line", (text) => stderrLines.push({ at: performance.now(), text }));
  const pending = new Map();
  const notifications = [];
  let nextId = 0;
  const send = (message) => {
    const raw = JSON.stringify(message);
    log.line(label, "client->agent", raw);
    child.stdin.write(`${raw}\n`);
  };
  createInterface({ input: child.stdout }).on("line", (raw) => {
    const at = performance.now();
    log.line(label, "agent->client", raw);
    let message;
    try {
      message = JSON.parse(raw);
    } catch {
      return;
    }
    if (message.method !== undefined && message.id !== undefined) {
      // A request of the agent. The spike grants no permission and serves no other client method.
      if (message.method === "session/request_permission") send({ jsonrpc: "2.0", id: message.id, result: { outcome: { outcome: "cancelled" } } });
      else send({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: `The spike does not serve ${message.method}` } });
    } else if (message.method !== undefined) {
      notifications.push({ at, message });
    } else {
      pending.get(message.id)?.resolve({ at, message });
      pending.delete(message.id);
    }
  });
  const exited = new Promise((resolve) => child.once("exit", resolve));
  child.once("exit", (code, signal) => {
    for (const { reject } of pending.values()) reject(new Error(`${label}: the adapter exited (${code ?? signal})`));
    pending.clear();
  });
  return {
    spawnedAt,
    stderrLines,
    notifications,
    async request(method, params, timeoutMs = 120_000) {
      if (!ALLOWED_METHODS.has(method)) throw new Error(`The spike does not send ${method}.`);
      const id = ++nextId;
      const reply = new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
      const sentAt = performance.now();
      send({ jsonrpc: "2.0", id, method, params });
      let timer;
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label}: no answer to ${method} in ${timeoutMs} ms`)), timeoutMs);
      });
      try {
        const { at, message } = await Promise.race([reply, timeout]);
        return { sentAt, at, ms: at - sentAt, result: message.result, error: message.error };
      } finally {
        clearTimeout(timer);
      }
    },
    async close() {
      if (child.exitCode === null && child.signalCode === null) {
        try {
          process.kill(-child.pid, "SIGTERM");
        } catch {}
        await exited;
      }
    },
  };
}

const initialize = (adapter) =>
  adapter.request("initialize", {
    protocolVersion: 1,
    clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
  });

function mustSucceed(reply, what) {
  if (reply.error) throw new Error(`${what} failed: ${JSON.stringify(reply.error)}`);
  return reply.result;
}


const optionOf = (configOptions, id) => configOptions?.find((option) => option.id === id);
const flatValues = (option) => (option?.options ?? []).flatMap((entry) => ("options" in entry ? entry.options : [entry]));
const current = (configOptions, id) => optionOf(configOptions, id)?.currentValue ?? "(no option)";

/** The `[session/create] ... phase=<name> durationMs=<n>` lines that the adapter writes to stderr, between two times. */
function phasesBetween(stderrLines, from, to) {
  return stderrLines
    .filter(({ at, text }) => at >= from && at <= to && text.includes("[session/create]"))
    .map(({ text }) => {
      const match = text.match(/phase=(\S+) durationMs=(\d+)/);
      return match ? { phase: match[1], ms: Number(match[2]) } : undefined;
    })
    .filter(Boolean);
}

const ms = (value) => `${Math.round(value)} ms`;
const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
function summary(values) {
  const max = Math.max(...values);
  const gap = G2_LIMIT_MS - max;
  return `median ${ms(median(values))}, max ${ms(max)}, min ${ms(Math.min(...values))}; gap to 2 s: max is ${ms(Math.abs(gap))} ${gap >= 0 ? "under" : "over"} the limit`;
}

const MISSING_REASONS = {
  model: [
    "session-config-options.js:111: the adapter adds the model option only when `models.availableModels` has an entry.",
    "v1/acp-agent.js:8744-8745: those rows come from `initializationResult.models`, the model list of Claude Code's own initialize answer, narrowed by settings and a provider route.",
    "session-model.js:617-621: an empty list gives `availableModels: []`.",
  ],
  effort: [
    "session-effort.js:135-138: the adapter adds the effort option only when the current model has `supportsEffort` and at least one level in `supportedEffortLevels`.",
    "session-effort.js:110-111: those levels come from the model row of Claude Code.",
  ],
};


async function main() {
  const claude = findClaude();
  const root = mkdtempSync(join(tmpdir(), "p1-session-config-options-"));
  const home = join(root, "home");
  const cwd = join(root, "workspace");
  mkdirSync(home);
  mkdirSync(cwd);
  const claudeVersion = execFileSync(claude, ["--version"], { env: cleanEnv(home), encoding: "utf8" }).trim();
  const adapterVersion = JSON.parse(readFileSync(ADAPTER_MANIFEST, "utf8")).version;
  console.log("P1: session config options of the real ACP adapter. The spike sends no prompt.");
  console.log(`Claude Code ${claudeVersion}, ${ADAPTER} ${adapterVersion}, Node.js ${process.version}, Darwin ${release()}`);
  console.log(`${availableParallelism()} cores, load average ${loadavg().map((value) => value.toFixed(2)).join(" ")}`);
  console.log(`Temporary folder: ${root}`);
  console.log(`claude auth status under the temporary HOME: loggedIn=${assertNoLogin(claude, home)}`);

  const log = openLog();
  const alpha = await startMcpServer("alpha");
  const beta = await startMcpServer("beta");
  const spawnTimes = [];
  const spawnPhases = [];
  const missing = [];

  try {
    // 1. initialize and session/new, no prompt.
    const main = startAdapter({ label: "main", claude, home, cwd, log });
    const init = mustSucceed(await initialize(main), "initialize");
    const created = await main.request("session/new", sessionParams(cwd, [alpha]));
    const { sessionId, configOptions } = mustSucceed(created, "session/new");
    const firstStart = created.at - main.spawnedAt;
    console.log("\n== 1. session/new, no prompt ==");
    console.log(`initialize: protocolVersion ${init.protocolVersion}, sessionCapabilities.options ${JSON.stringify(init.agentCapabilities?.sessionCapabilities?.options)}, authMethods ${JSON.stringify(init.authMethods)}`);
    console.log(`session ${sessionId}: config options ${configOptions.map(({ id }) => id).join(", ")}`);
    const model = optionOf(configOptions, "model");
    const effort = optionOf(configOptions, "effort");
    if (model) {
      console.log(`Model list (current: ${model.currentValue}):`);
      for (const entry of flatValues(model)) console.log(`  ${entry.value.padEnd(24)} ${entry.name}${entry.description ? ` | ${entry.description}` : ""}`);
    } else missing.push("model");
    if (effort) console.log(`Effort list (current: ${effort.currentValue}): ${flatValues(effort).map(({ value }) => value).join(", ")}`);
    else missing.push("effort");

    // 2. session/set_config_option for a model and an effort.
    console.log("\n== 2. session/set_config_option ==");
    let options = configOptions;
    let chosenModel;
    let chosenEffort;
    if (model) {
      chosenModel = flatValues(model).find(({ value }) => value !== model.currentValue && value !== "default")?.value;
      const reply = await main.request("session/set_config_option", { sessionId, configId: "model", value: chosenModel });
      options = mustSucceed(reply, "set model").configOptions;
      console.log(`set model = ${chosenModel} (${ms(reply.ms)}) -> adapter reports model=${current(options, "model")}, effort=${current(options, "effort")}, effort levels ${flatValues(optionOf(options, "effort")).map(({ value }) => value).join(", ") || "(none)"}`);
    }
    const effortNow = optionOf(options, "effort");
    if (effortNow) {
      const levels = flatValues(effortNow).map(({ value }) => value);
      chosenEffort = levels.includes("high") && effortNow.currentValue !== "high" ? "high" : levels.find((value) => value !== effortNow.currentValue && value !== "default");
      const reply = await main.request("session/set_config_option", { sessionId, configId: "effort", value: chosenEffort });
      options = mustSucceed(reply, "set effort").configOptions;
      console.log(`set effort = ${chosenEffort} (${ms(reply.ms)}) -> adapter reports model=${current(options, "model")}, effort=${current(options, "effort")}`);
      const refused = await main.request("session/set_config_option", { sessionId, configId: "effort", value: "not-a-level" });
      console.log(`set effort = not-a-level -> ${refused.error ? `error ${refused.error.code} ${refused.error.message}` : "accepted (unexpected)"}`);
    }
    const kinds = main.notifications.map(({ message }) => message.params?.update?.sessionUpdate ?? message.method);
    console.log(`Notifications so far: ${[...new Set(kinds)].join(", ")}`);

    // 3. G2 (b): session/resume of the same session with another MCP server list.
    console.log("\n== 3. G2 (b): session/resume with another MCP server list, in the running adapter ==");
    const resumeTimes = [];
    const resumedValues = new Set();
    let servers = [alpha];
    for (let run = 1; run <= RESUME_RUNS; run += 1) {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      servers = servers.length === 1 ? [alpha, beta] : [alpha];
      const before = { alpha: alpha.requests.length, beta: beta.requests.length };
      const reply = await main.request("session/resume", { sessionId, ...sessionParams(cwd, servers) });
      const result = mustSucceed(reply, `resume ${run}`);
      resumeTimes.push(reply.ms);
      resumedValues.add(`model=${current(result.configOptions, "model")} effort=${current(result.configOptions, "effort")}`);
      const noConversation = main.stderrLines.find(({ at, text }) => at >= reply.sentAt && at <= reply.at && text.includes("has no stored conversation"));
      const phases = phasesBetween(main.stderrLines, reply.sentAt, reply.at);
      const starts = phases.filter(({ phase }) => phase === "sdk-initialize").map(({ ms: value }) => value);
      await new Promise((resolve) => setTimeout(resolve, 500));
      const posts = (server) => server.requests.slice(before[server.name]).filter(({ verb }) => verb === "POST");
      const alphaPosts = posts(alpha).map(({ at }) => Math.round(at - reply.sentAt)).join(", ");
      console.log(
        `resume ${run} [${servers.map(({ name }) => name).join(", ")}]: ${ms(reply.ms)}; model=${current(result.configOptions, "model")} effort=${current(result.configOptions, "effort")}; ` +
          `failed --resume attempt ${noConversation ? ms(noConversation.at - reply.sentAt) : "none"}, then a fresh start (sdk-initialize ${starts.join(" + ")} ms); ` +
          `MCP POST requests up to 500 ms after the answer: alpha ${posts(alpha).length} (at ${alphaPosts} ms from the request), beta ${posts(beta).length}`,
      );
    }
    console.log(summary(resumeTimes));
    console.log(`values after the resumes: ${[...resumedValues].join(" | ")}; section 2 set model=${chosenModel} effort=${chosenEffort}`);
    const same = await main.request("session/resume", { sessionId, ...sessionParams(cwd, servers) });
    mustSucceed(same, "resume with the same list");
    console.log(`control: resume with the same list as before: ${ms(same.ms)}`);
    if (model && effortNow) {
      const otherModel = flatValues(optionOf(options, "model")).find(({ value }) => value !== current(options, "model") && value !== "default")?.value;
      const reply = await main.request("session/resume", {
        sessionId,
        ...sessionParams(cwd, [alpha]),
        configOptions: [
          { configId: "model", value: otherModel },
          { configId: "effort", value: "low" },
        ],
      });
      const result = mustSucceed(reply, "resume with configOptions");
      console.log(`resume with configOptions model=${otherModel} effort=low: ${ms(reply.ms)} -> adapter reports model=${current(result.configOptions, "model")}, effort=${current(result.configOptions, "effort")}`);
    }
    // Let the last Claude Code finish its MCP requests, so they do not count for the next section.
    await new Promise((resolve) => setTimeout(resolve, 500));
    await main.close();
    await new Promise((resolve) => setTimeout(resolve, 500));

    // 4. G2 (a): spawn of the adapter process to the session/new answer, a new process each run.
    console.log("\n== 4. G2 (a): spawn of the adapter process to the session/new answer ==");
    console.log(`run 0, the first start in the new HOME (section 1): ${ms(firstStart)}`);
    for (let run = 1; run <= SPAWN_RUNS; run += 1) {
      const adapter = startAdapter({ label: `spawn-${run}`, claude, home, cwd, log });
      const mcpBefore = alpha.requests.length;
      const initReply = await initialize(adapter);
      mustSucceed(initReply, "initialize");
      const newReply = await adapter.request("session/new", sessionParams(cwd, [alpha]));
      mustSucceed(newReply, "session/new");
      const total = newReply.at - adapter.spawnedAt;
      spawnTimes.push(total);
      const phases = phasesBetween(adapter.stderrLines, newReply.sentAt, newReply.at);
      spawnPhases.push(phases);
      await new Promise((resolve) => setTimeout(resolve, 500));
      const mcp = alpha.requests.slice(mcpBefore).filter(({ verb }) => verb === "POST").map(({ at }) => Math.round(at - newReply.at));
      console.log(
        `run ${run}: ${ms(total)} (spawn to initialize answer ${ms(initReply.at - adapter.spawnedAt)}, session/new ${ms(newReply.ms)}: ${phases.map(({ phase, ms: value }) => `${phase} ${value}`).join(", ")}); ` +
          `alpha got ${mcp.length} POST requests up to 500 ms after the answer, at ${mcp.join(", ")} ms from the answer`,
      );
      await adapter.close();
    }
    console.log(summary(spawnTimes));
    const phaseNames = [...new Set(spawnPhases.flat().map(({ phase }) => phase))];
    console.log(
      `median of each adapter phase of session/new: ${phaseNames.map((name) => `${name} ${median(spawnPhases.map((phases) => phases.find(({ phase }) => phase === name)?.ms ?? 0))}`).join(", ")} ms`,
    );
    // What the spawn to the initialize answer is made of: the start of Node.js, and the load of the adapter's modules.
    const timeCommand = (command, args) => {
      const runs = [];
      for (let run = 0; run < 5; run += 1) {
        const started = performance.now();
        execFileSync(command, args, { cwd, env: cleanEnv(home), stdio: "ignore" });
        runs.push(performance.now() - started);
      }
      return `median ${ms(median(runs))} (${runs.map(Math.round).join(", ")})`;
    };
    console.log(`limiter check, 5 runs each: node -e 0 ${timeCommand(process.execPath, ["-e", "0"])}; node <adapter> --version (Node.js start and the module load of the adapter) ${timeCommand(process.execPath, [ADAPTER_ENTRY, "--version"])}; claude --version ${timeCommand(claude, ["--version"])}`);

    // Why a resume after the end of the process cannot be timed here.
    const cold = startAdapter({ label: "cold-resume", claude, home, cwd, log });
    mustSucceed(await initialize(cold), "initialize");
    const coldReply = await cold.request("session/resume", { sessionId, ...sessionParams(cwd, [alpha]) });
    console.log(
      `\nresume of the session in a new adapter process: ${coldReply.error ? `error ${coldReply.error.code} ${coldReply.error.message}` : "answered"} after ${ms(coldReply.ms)} (spawn to answer ${ms(coldReply.at - cold.spawnedAt)})`,
    );
    await cold.close();

    // 5. Missing options.
    console.log("\n== 5. Missing options ==");
    if (missing.length === 0) console.log("none: the answer to session/new has the model option and the effort option");
    for (const id of missing) {
      console.log(`The ${id} option is missing. Source (dist/ of ${ADAPTER} ${adapterVersion}):`);
      for (const reason of MISSING_REASONS[id]) console.log(`  ${reason}`);
    }
    if (model && effort && chosenModel && chosenEffort && current(options, "model") === chosenModel && current(options, "effort") === chosenEffort) {
      console.log(`The adapter reports the two new values: model=${chosenModel}, effort=${chosenEffort}`);
    }
  } finally {
    alpha.close();
    beta.close();
    const lines = await log.close();
    const hits = scanForSecrets(LOG_PATH);
    console.log(`\nRaw JSON-RPC log: ${relative(process.cwd(), LOG_PATH)} (${lines} lines). Secret scan: ${hits.length} hits${hits.length ? `: ${[...new Set(hits)].join(" | ")}` : ""}`);
  }
}

await main();
