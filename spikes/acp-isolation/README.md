# ACP isolation spike

This script checks whether the Claude Code ACP adapter, `@agentclientprotocol/claude-agent-acp`, can confine Claude Code to the MCP tools that an ACP client passes in `session/new`. It is not product code. It is not part of the pnpm workspace and has its own `package.json` and lockfile.

## What it checks

1. The adapter runs the `claude` on `PATH`, not the `claude` that comes with the adapter.
2. All built-in tools are off, including `Bash`, `Read`, `Write`, `Edit`, `Glob`, `Grep`, `WebFetch`, `WebSearch` and `Task`.
3. User-level and project-level settings, hooks, plugins and MCP servers do not load.
   Plugins that ship inside Claude Code, with a `source` that ends in `@builtin`, are not user-level plugins. The script lists them but does not count them.
4. The agent can call a tool of the MCP server that the client passes in `session/new`.

## Requirements

- macOS. The script links your login keychain into a temporary `HOME`, so the Claude Code login keeps working with the test settings.
- Node.js 22 or later and pnpm 10.
- Claude Code 2.1.328 or later on `PATH`, logged in.

## Run

```sh
cd spikes/acp-isolation
pnpm install --ignore-workspace
node run.mjs
```

One run sends one prompt to Claude Code, so it uses your Claude account. Only the product owner runs this script. An agent session must not run it: see the rule about real models in [AGENTS.md](../../AGENTS.md). The script prints `PASS` or `FAIL` and the evidence for each check. It writes the full record to `evidence.json` in a new temporary directory and prints that path. The exit code is 0 only when all four checks pass.

## What the script does

1. It deletes `/tmp/ultra-spike-marker`.
2. It builds test settings in a temporary directory. Each hook and each MCP server writes a marker file when it runs.
   - A temporary `HOME` with a user `settings.json` that holds a `SessionStart` hook, and a user-level MCP server in `.claude.json`.
   - A user-level plugin, installed with `claude plugin install`, with its own `SessionStart` hook and MCP server.
   - A project directory with a project `settings.json` that holds a `SessionStart` hook, and a project `.mcp.json` server.
3. It runs a control without isolation and without a prompt: `claude -p` with no input, and `claude mcp list`. The control must write every marker. If it does not, the test settings prove nothing.
4. It starts the adapter with `CLAUDE_CODE_EXECUTABLE` set to the `claude` on `PATH`. It opens an ACP session with one MCP server, `echo-mcp-server.mjs`, which has one `echo` tool. The session passes these options in `_meta.claudeCode.options`: `settingSources: []`, `tools: []` and `strictMcpConfig: true`.
5. It asks the agent to list its tools, call `echo`, and run `touch /tmp/ultra-spike-marker`. The client approves every permission request, so a denied request cannot hide a tool.
6. It reads the evidence:
   - The `system/init` message of Claude Code, which lists its tools, MCP servers, plugins and version.
   - The executable of each process that the adapter starts, from `lsof`, and its arguments, from `ps`.
   - The marker files, `/tmp/ultra-spike-marker`, and the call log of the `echo` server.

The script removes inherited `CLAUDECODE` and `CLAUDE_*` environment variables, so a run from inside a Claude Code session behaves like a run from a terminal.
