import * as acp from "@agentclientprotocol/sdk";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { writeFileSync } from "node:fs";
import { Readable, Writable } from "node:stream";
import { ADAPTER_ENTRY, cleanEnv, sessionOptions } from "./claude.mjs";

const setup = ({ cwd, mcpServers }) => ({
  cwd,
  mcpServers,
  _meta: { systemPrompt: { append: "You run inside a spike." }, claudeCode: { options: sessionOptions(mcpServers.map(({ name }) => name)) } },
});

/** Starts the real adapter, sends ACP `initialize` and `session/new`, calls `run`, and stops the adapter. It has no code that sends a prompt. */
export async function withAdapterSession({ claude, home, cwd, mcpServers, stderrPath }, run) {
  const adapter = spawn(process.execPath, [ADAPTER_ENTRY], {
    cwd,
    env: { ...cleanEnv(home), CLAUDE_CODE_EXECUTABLE: claude },
    stdio: ["pipe", "pipe", "pipe"],
    detached: true,
  });
  const stopOnInterrupt = () => {
    process.kill(-adapter.pid, "SIGTERM");
    process.exit(130);
  };
  process.once("SIGINT", stopOnInterrupt);
  const stderr = [];
  adapter.stderr.on("data", (chunk) => stderr.push(chunk));
  const client = acp
    .client({ name: "tools-list-changed-spike" })
    .onRequest(acp.methods.client.session.requestPermission, () => ({ outcome: { outcome: "cancelled" } }))
    .onNotification("*", () => undefined);
  try {
    await client.connectWith(acp.ndJsonStream(Writable.toWeb(adapter.stdin), Readable.toWeb(adapter.stdout)), async (agent) => {
      await agent.request(acp.methods.agent.initialize, {
        protocolVersion: acp.PROTOCOL_VERSION,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      });
      const { sessionId } = await agent.request(acp.methods.agent.session.new, setup({ cwd, mcpServers }));
      await run({ resumeWith: (servers) => agent.request(acp.methods.agent.session.resume, { sessionId, ...setup({ cwd, mcpServers: servers }) }) });
    });
  } finally {
    process.off("SIGINT", stopOnInterrupt);
    if (adapter.exitCode === null && adapter.signalCode === null) {
      const exited = once(adapter, "exit");
      process.kill(-adapter.pid, "SIGTERM");
      await exited;
    }
    writeFileSync(stderrPath, Buffer.concat(stderr));
  }
}
