import { execFileSync } from "node:child_process";
import { accessSync, constants, mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { release, tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";

const ADAPTER = "@agentclientprotocol/claude-agent-acp";
const adapterManifest = createRequire(import.meta.url).resolve(`${ADAPTER}/package.json`);
export const ADAPTER_ENTRY = join(dirname(adapterManifest), "dist", "index.js");

export function findClaude() {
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

/** Only these variables reach the processes that the script starts, so no credential and no Claude Code setting of the caller does. */
export function cleanEnv(home) {
  const { PATH, TMPDIR, LANG = "en_US.UTF-8" } = process.env;
  return { PATH, TMPDIR, LANG, HOME: home, DISABLE_AUTOUPDATER: "1" };
}

/** Makes a new temporary folder and prints the versions. Nothing deletes the folder. */
export function startResults(claude) {
  const root = mkdtempSync(join(tmpdir(), "tools-list-changed-"));
  const claudeVersion = execFileSync(claude, ["--version"], { env: cleanEnv(root), encoding: "utf8" }).trim();
  const { version } = JSON.parse(readFileSync(adapterManifest, "utf8"));
  console.log(`Results: ${root}`);
  console.log(`Claude Code ${claudeVersion}, ${ADAPTER} ${version}, Node.js ${process.version}, Darwin ${release()}`);
  return root;
}

/** Makes an empty HOME and an empty workspace, and stops the script when Claude Code has a login there. */
export function emptyHome(claude, dir) {
  const home = join(dir, "home");
  const cwd = join(dir, "workspace");
  mkdirSync(home, { recursive: true });
  mkdirSync(cwd);
  let status;
  try {
    status = execFileSync(claude, ["auth", "status", "--json"], { env: cleanEnv(home), encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch (error) {
    status = error.stdout;
  }
  if (JSON.parse(status).loggedIn !== false) throw new Error("Claude Code has a login under the temporary HOME. The script stops here.");
  return { home, cwd };
}

/** The options of `claudeCodeDefinition` in apps/desktop/src/main/agent-definition.ts. */
export const sessionOptions = (serverNames) => ({
  tools: [],
  settingSources: [],
  strictMcpConfig: true,
  allowedTools: serverNames.map((name) => `mcp__${name}`),
});
