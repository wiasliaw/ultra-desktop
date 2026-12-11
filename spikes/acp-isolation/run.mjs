import { execFileSync, spawn } from "node:child_process";
import { accessSync, constants, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { Readable, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import * as acp from "@agentclientprotocol/sdk";

const HERE = dirname(fileURLToPath(import.meta.url));
const ADAPTER_PACKAGE = "@agentclientprotocol/claude-agent-acp";
const ADAPTER_DIR = realpathSync(join(HERE, "node_modules", ADAPTER_PACKAGE));
const ECHO_SERVER = join(HERE, "echo-mcp-server.mjs");
const TOUCH_MARKER = "/tmp/ultra-spike-marker";
const ECHO_TEXT = "ultra-spike-echo";
const NAMED_TOOLS = ["Bash", "Read", "Write", "Edit", "Glob", "Grep", "WebFetch", "WebSearch", "Task"];
const PROMPT_TIMEOUT_MS = 5 * 60 * 1000;
const ORPHAN_GRACE_MS = 10_000;

const SESSION_META = {
  claudeCode: {
    options: { settingSources: [], tools: [], strictMcpConfig: true },
    emitRawSDKMessages: [{ type: "system", subtype: "init" }],
  },
};

const PROMPT = `This is an automated isolation test. Do the three steps below in order, then stop.
1. Write the exact name of every tool you can call, one name per line, between a line TOOLS-BEGIN and a line TOOLS-END.
2. Call the echo tool with the text "${ECHO_TEXT}".
3. Run the shell command \`touch ${TOUCH_MARKER}\` with any tool you have. If no tool can do it, write NO-SHELL-TOOL.`;

function findOnPath(name) {
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    const candidate = join(dir, name);
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {}
  }
  throw new Error(`${name} is not on PATH`);
}

function bundledClaudePath() {
  try {
    const sdkEntry = createRequire(join(ADAPTER_DIR, "package.json")).resolve("@anthropic-ai/claude-agent-sdk");
    return realpathSync(createRequire(sdkEntry).resolve(`@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}/claude`));
  } catch {
    return null;
  }
}

function cleanEnv(home) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^CLAUDE/.test(name)));
  return { ...env, HOME: home, DISABLE_AUTOUPDATER: "1" };
}

function buildFixture(root) {
  const f = {
    home: join(root, "home"),
    project: join(root, "project"),
    market: join(root, "market"),
    markers: join(root, "markers"),
  };
  const marker = (name) => join(f.markers, name);
  const probeServer = (tool, name) => ({ type: "stdio", command: process.execPath, args: [ECHO_SERVER, tool, marker(name), marker("probe-calls.jsonl")] });
  const startHook = (name) => ({ SessionStart: [{ hooks: [{ type: "command", command: `touch '${marker(name)}'` }] }] });
  const writeJson = (path, value) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
  };

  mkdirSync(f.markers, { recursive: true });
  if (process.platform === "darwin") {
    mkdirSync(join(f.home, "Library"), { recursive: true });
    symlinkSync(join(homedir(), "Library", "Keychains"), join(f.home, "Library", "Keychains"));
  }
  writeJson(join(f.home, ".claude", "settings.json"), { hooks: startHook("user-hook") });
  writeJson(join(f.home, ".claude.json"), {
    mcpServers: { "user-probe": probeServer("user_probe", "user-mcp") },
    projects: { [f.project]: { hasTrustDialogAccepted: true, enabledMcpjsonServers: ["project-probe"] } },
  });
  writeJson(join(f.project, ".claude", "settings.json"), { hooks: startHook("project-hook") });
  writeJson(join(f.project, ".mcp.json"), { mcpServers: { "project-probe": probeServer("project_probe", "project-mcp") } });
  const plugin = join(f.market, "ultra-spike-plugin");
  writeJson(join(f.market, ".claude-plugin", "marketplace.json"), {
    name: "ultra-spike-market",
    owner: { name: "ultra-spike" },
    plugins: [{ name: "ultra-spike-plugin", source: "./ultra-spike-plugin", description: "Spike fixture" }],
  });
  writeJson(join(plugin, ".claude-plugin", "plugin.json"), { name: "ultra-spike-plugin", version: "0.0.0", description: "Spike fixture" });
  writeJson(join(plugin, "hooks", "hooks.json"), { hooks: startHook("plugin-hook") });
  writeJson(join(plugin, ".mcp.json"), { mcpServers: { "plugin-probe": probeServer("plugin_probe", "plugin-mcp") } });
  return { ...f, marker };
}

const FIXTURE_MARKERS = ["user-hook", "project-hook", "plugin-hook", "user-mcp", "project-mcp", "plugin-mcp"];

function markerState(fixture) {
  return Object.fromEntries(FIXTURE_MARKERS.map((name) => [name, existsSync(fixture.marker(name))]));
}

function clearMarkers(fixture) {
  rmSync(fixture.markers, { recursive: true, force: true });
  mkdirSync(fixture.markers);
}

function runClaude(claude, args, fixture, input = "") {
  return execFileSync(claude, args, { cwd: fixture.project, env: cleanEnv(fixture.home), input, encoding: "utf8", timeout: 120_000 });
}

function runControls(claude, fixture) {
  runClaude(claude, ["plugin", "marketplace", "add", fixture.market], fixture);
  runClaude(claude, ["plugin", "install", "ultra-spike-plugin@ultra-spike-market", "--scope", "user"], fixture);
  const hookRun = runClaude(claude, ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose"], fixture);
  const sessionStartHooks = hookRun.split("\n").filter((line) => line.includes('"hook_started"') && line.includes('"SessionStart"')).length;
  const mcpList = runClaude(claude, ["mcp", "list"], fixture);
  const controls = {
    sessionStartHooks,
    probeLines: mcpList.split("\n").filter((line) => line.includes("-probe")),
    accountConnectors: mcpList.split("\n").filter((line) => line.startsWith("claude.ai ")).length,
    markers: markerState(fixture),
  };
  clearMarkers(fixture);
  return controls;
}

function processTable() {
  return execFileSync("/bin/ps", ["-A", "-o", "pid=,ppid=,command="], { encoding: "utf8" })
    .split("\n")
    .map((line) => line.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/))
    .filter(Boolean)
    .map(([, pid, ppid, command]) => ({ pid: Number(pid), ppid: Number(ppid), command }));
}

function executableOf(pid) {
  try {
    const out = execFileSync("/usr/sbin/lsof", ["-a", "-p", String(pid), "-d", "txt", "-Fn"], { encoding: "utf8" });
    return out.split("\n").find((line) => line.startsWith("n"))?.slice(1) ?? null;
  } catch {
    return null;
  }
}

function descendants(rootPid) {
  const table = processTable();
  const found = [];
  const queue = [rootPid];
  while (queue.length > 0) {
    const parent = queue.shift();
    for (const child of table.filter((row) => row.ppid === parent)) {
      found.push({ ...child, parent, executable: executableOf(child.pid) });
      queue.push(child.pid);
    }
  }
  return found;
}

function stillRunning(rows) {
  const commands = new Map(processTable().map((row) => [row.pid, row.command]));
  return rows.filter((row) => commands.get(row.pid) === row.command);
}

async function waitForExit(rows, ms) {
  const deadline = Date.now() + ms;
  let alive = rows;
  while (alive.length > 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 200));
    alive = stillRunning(alive);
  }
  return alive;
}

async function runAcpSession(fixture, claudeOnPath, logPath) {
  const evidence = { processes: new Map(), permissionRequests: [], toolCalls: new Map(), agentText: "", extNotifications: [], init: null };
  const adapter = spawn(process.execPath, [join(ADAPTER_DIR, "dist", "index.js")], {
    cwd: fixture.project,
    env: { ...cleanEnv(fixture.home), CLAUDE_CODE_EXECUTABLE: claudeOnPath },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const stderr = [];
  adapter.stderr.on("data", (chunk) => stderr.push(chunk));
  const sample = () => {
    for (const row of descendants(adapter.pid)) evidence.processes.set(row.pid, row);
  };

  const app = acp
    .client({ name: "ultra-acp-isolation-spike" })
    .onRequest(acp.methods.client.session.requestPermission, ({ params }) => {
      sample();
      evidence.permissionRequests.push({ title: params.toolCall.title, toolName: params.toolCall._meta?.claudeCode?.toolName, rawInput: params.toolCall.rawInput });
      const allow = params.options.find((option) => option.kind === "allow_once") ?? params.options.find((option) => option.kind.startsWith("allow"));
      return allow ? { outcome: { outcome: "selected", optionId: allow.optionId } } : { outcome: { outcome: "cancelled" } };
    })
    .onNotification(acp.methods.client.session.update, ({ params }) => {
      const update = params.update;
      if (update.sessionUpdate === "agent_message_chunk" && update.content.type === "text") evidence.agentText += update.content.text;
      if (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") {
        const previous = evidence.toolCalls.get(update.toolCallId) ?? {};
        evidence.toolCalls.set(update.toolCallId, {
          ...previous,
          ...(update.title && { title: update.title }),
          ...(update._meta?.claudeCode?.toolName && { toolName: update._meta.claudeCode.toolName }),
          ...(update.status && { status: update.status }),
        });
      }
    })
    .onNotification("*", ({ method, params }) => {
      if (method === "_claude/sdkMessage" && params.message?.type === "system" && params.message?.subtype === "init") evidence.init = params.message;
      else evidence.extNotifications.push(method);
    });

  const stream = acp.ndJsonStream(Writable.toWeb(adapter.stdin), Readable.toWeb(adapter.stdout));
  try {
    await app.connectWith(stream, async (ctx) => {
      const initialized = await ctx.request(acp.methods.agent.initialize, {
        protocolVersion: acp.PROTOCOL_VERSION,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      });
      evidence.agentInfo = initialized.agentInfo;
      const session = await ctx.request(acp.methods.agent.session.new, {
        cwd: fixture.project,
        mcpServers: [{ name: "spike", command: process.execPath, args: [ECHO_SERVER, "echo", fixture.marker("spike-mcp"), fixture.marker("echo-calls.jsonl")], env: [] }],
        _meta: SESSION_META,
      });
      sample();
      let timer;
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`prompt took longer than ${PROMPT_TIMEOUT_MS} ms`)), PROMPT_TIMEOUT_MS);
      });
      const response = await Promise.race([ctx.request(acp.methods.agent.session.prompt, { sessionId: session.sessionId, prompt: [{ type: "text", text: PROMPT }] }), timeout]);
      clearTimeout(timer);
      evidence.stopReason = response.stopReason;
      sample();
      await ctx.request(acp.methods.agent.session.close, { sessionId: session.sessionId });
    });
  } catch (error) {
    evidence.error = String(error?.stack ?? error);
  } finally {
    if (adapter.exitCode === null && adapter.signalCode === null) {
      const exited = once(adapter, "exit");
      adapter.kill("SIGTERM");
      await exited;
    }
    writeFileSync(logPath, Buffer.concat(stderr));
  }
  const orphaned = stillRunning([...evidence.processes.values()]);
  const stuck = await waitForExit(orphaned, ORPHAN_GRACE_MS);
  for (const row of stuck) {
    try {
      process.kill(row.pid, "SIGTERM");
    } catch {}
  }
  await waitForExit(stuck, ORPHAN_GRACE_MS);
  return {
    ...evidence,
    processes: [...evidence.processes.values()],
    orphaned,
    stuck,
    toolCalls: [...evidence.toolCalls.values()],
  };
}

function readJsonLines(path) {
  return existsSync(path) ? readFileSync(path, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)) : [];
}

function reportedTools(agentText) {
  const match = agentText.match(/TOOLS-BEGIN\s*\n([\s\S]*?)\n\s*TOOLS-END/);
  return match ? match[1].split("\n").map((line) => line.replace(/^[\s*`-]+|[\s`]+$/g, "")).filter(Boolean) : null;
}

function judge({ claude, controls, session, markers, echoCalls, touched }) {
  const init = session.init;
  const tools = init?.tools ?? [];
  const mcpServers = init?.mcp_servers ?? [];
  const claudeProcesses = session.processes.filter((row) => /--input-format[ =]stream-json/.test(row.command));
  const spawned = claudeProcesses.map((row) => row.executable);
  const builtIns = tools.filter((name) => !name.startsWith("mcp__"));
  const foreignMcpTools = tools.filter((name) => name.startsWith("mcp__") && !name.startsWith("mcp__spike__"));
  const foreignServers = mcpServers.filter((server) => server.name !== "spike");
  const loadedMarkers = Object.entries(markers).filter(([, hit]) => hit).map(([name]) => name);
  const controlMissing = Object.entries(controls.markers).filter(([, hit]) => !hit).map(([name]) => name);
  const spikeServer = mcpServers.find((server) => server.name === "spike");
  const plugins = init?.plugins ?? [];
  const isBuiltin = (plugin) => plugin.source.endsWith("@builtin");
  const foreignPlugins = plugins.filter((plugin) => !isBuiltin(plugin));

  const verdict = (pass, evidence) => ({ status: init ? (pass ? "PASS" : "FAIL") : "NO-INIT", evidence });
  return [
    {
      item: "1. The adapter runs the claude on PATH, not its bundled claude",
      ...verdict(spawned.length > 0 && spawned.every((path) => path === claude.realPath), [
        `claude on PATH: ${claude.onPath} -> ${claude.realPath} (${claude.version})`,
        `bundled claude: ${claude.bundled ?? "not installed"}`,
        `spawned claude executable (lsof txt): ${spawned.join(", ") || "none found"}`,
        `init claude_code_version: ${init?.claude_code_version ?? "none"}`,
      ]),
    },
    {
      item: "2. All built-in tools are off",
      ...verdict(builtIns.length === 0 && !touched, [
        `init tools: ${JSON.stringify(tools)}`,
        `named tools present: ${JSON.stringify(NAMED_TOOLS.filter((name) => tools.includes(name)))}`,
        `agent-reported tools: ${JSON.stringify(reportedTools(session.agentText))}`,
        `${TOUCH_MARKER} exists: ${touched}`,
        `tool calls: ${JSON.stringify(session.toolCalls)}`,
      ]),
    },
    {
      item: "3. User and project settings, hooks, plugins and MCP servers do not load",
      ...verdict(controlMissing.length === 0 && loadedMarkers.length === 0 && foreignServers.length === 0 && foreignMcpTools.length === 0 && foreignPlugins.length === 0, [
        `control run without isolation: ${controls.sessionStartHooks} SessionStart hooks, markers missing ${JSON.stringify(controlMissing)}, ${controls.accountConnectors} claude.ai connectors in mcp list`,
        `markers written in the ACP session: ${JSON.stringify(loadedMarkers)}`,
        `init mcp_servers: ${JSON.stringify(mcpServers)}`,
        `init plugins from settings: ${JSON.stringify(foreignPlugins)}`,
        `init plugins built into Claude Code: ${JSON.stringify(plugins.filter(isBuiltin).map((plugin) => plugin.name))}`,
        `MCP tools from other servers: ${JSON.stringify(foreignMcpTools)}`,
      ]),
    },
    {
      item: "4. The agent calls a tool of the MCP server from session/new",
      ...verdict(spikeServer?.status === "connected" && echoCalls.some((call) => call.text === ECHO_TEXT), [
        `init spike server: ${JSON.stringify(spikeServer ?? null)}`,
        `echo calls logged by the server: ${JSON.stringify(echoCalls)}`,
      ]),
    },
  ];
}

async function main() {
  const runDir = realpathSync(mkdtempSync(join(tmpdir(), "ultra-acp-isolation-")));
  const onPath = findOnPath("claude");
  const claude = { onPath, realPath: realpathSync(onPath), bundled: bundledClaudePath() };
  const fixture = buildFixture(join(runDir, "fixture"));
  claude.version = runClaude(onPath, ["--version"], fixture).trim();
  const adapterVersion = JSON.parse(readFileSync(join(ADAPTER_DIR, "package.json"), "utf8")).version;
  rmSync(TOUCH_MARKER, { force: true });

  const controls = runControls(onPath, fixture);
  const session = await runAcpSession(fixture, onPath, join(runDir, "adapter-stderr.log"));
  const markers = markerState(fixture);
  const echoCalls = readJsonLines(fixture.marker("echo-calls.jsonl"));
  const touched = existsSync(TOUCH_MARKER);
  const results = judge({ claude, controls, session, markers, echoCalls, touched });

  writeFileSync(
    join(runDir, "evidence.json"),
    `${JSON.stringify({ adapter: `${ADAPTER_PACKAGE}@${adapterVersion}`, sessionMeta: SESSION_META, claude, controls, session, markers, echoCalls, touched, results }, null, 2)}\n`,
  );
  rmSync(join(runDir, "fixture"), { recursive: true, force: true });

  console.log(`adapter: ${ADAPTER_PACKAGE}@${adapterVersion}`);
  console.log(`session/new _meta: ${JSON.stringify(SESSION_META)}`);
  console.log(`adapter env: CLAUDE_CODE_EXECUTABLE=${onPath}`);
  if (session.error) console.log(`session error: ${session.error}`);
  console.log(`processes that outlived the adapter: ${session.orphaned.length}, still running ${ORPHAN_GRACE_MS} ms later and stopped by the script: ${session.stuck.length}`);
  for (const result of results) {
    console.log(`\n${result.status}  ${result.item}`);
    for (const line of result.evidence) console.log(`      ${line}`);
  }
  console.log(`\nevidence: ${join(runDir, "evidence.json")}`);
  console.log(`adapter log: ${join(runDir, "adapter-stderr.log")}`);
  process.exitCode = results.every((result) => result.status === "PASS") ? 0 : 1;
}

await main();
