# Tool list change spike

This script measures whether Claude Code reads the tool list of an MCP server again after the server sends `notifications/tools/list_changed`. It is not product code. It is not part of the pnpm workspace and has its own `package.json` and lockfile. The results and their meaning are in [`devdoc/decisions/connector-in-session.md`](../../devdoc/decisions/connector-in-session.md).

## Requirements

- Node.js 24 or later, and pnpm 10.
- Claude Code 2.1.326 or later on `PATH`. It needs no login.
- `pnpm install` in the repo root. One scenario starts the agent endpoint of `packages/mcp-gateway`.

## Run

```sh
pnpm install
cd spikes/tools-list-changed
pnpm install --ignore-workspace
node run.mjs
```

A run takes about two minutes. To run one scenario, add its name, for example `node run.mjs kept-handler`.

`run.mjs` sends no prompt and uses no Claude account. It starts the real ACP adapter, sends ACP `initialize` and `session/new`, and then waits. The spike has no code that sends ACP `session/prompt`.

## What `run.mjs` does

It repeats these steps for each scenario:

1. It makes an empty `HOME` in a new folder under the system temp folder. The adapter and Claude Code get only `PATH`, `TMPDIR`, `LANG`, `HOME`, `DISABLE_AUTOUPDATER` and `CLAUDE_CODE_EXECUTABLE`. The script stops when `claude auth status` reports a login under that `HOME`.
2. It starts an MCP server named `local` with an empty tool list on a free port of `127.0.0.1`. A proxy on a second free port logs each request and each answer.
3. It starts the adapter with the session options of the app and opens a session with that server.
4. It waits 10 seconds after each of these steps and counts the `tools/list` requests:
   - no change
   - a new tool, `notes__add`, without a notification
   - `notifications/tools/list_changed`
   - `tasks__list` in the place of `notes__add`, with a notification
5. It stops the adapter and both listeners.

| Scenario | MCP server |
|---|---|
| `kept-handler` | Speaks MCP revision 2026-07-28. One handler serves the whole session. |
| `handshake` | Knows only the handshake from before that revision. |
| `app-endpoint` | The agent endpoint of the app, unchanged. It cannot send a notification, so the last two steps do not run. |

## What a run leaves on the machine

The script writes only in the new temp folder, and it deletes nothing. It prints the path of that folder. Each scenario has `requests.json`, the log that the script also prints, and `adapter-stderr.log`. Claude Code can contact its own servers when it starts. The script does not log those requests.

## `past-session-new.mjs`

This second script goes past `session/new`. The rule about real models in [AGENTS.md](../../AGENTS.md) stops at `session/new`, so **no agent runs this script without the agreement of the product owner**. The owner agreed to its three steps on 2026-12-24. The script refuses to start without a flag:

```sh
node past-session-new.mjs --past-session-new
```

It sends no prompt and uses the same kind of empty `HOME`. It takes about 30 seconds. The three steps:

1. ACP `session/resume` of the live session, with one more MCP server in the list.
2. The Agent SDK control requests `mcp_status` and `list_permission_rules`, on a query that never gets a user message.
3. The Agent SDK control request `mcp_call` with `check_permissions: true`, for a tool that appeared after the start. It runs once with the rule `mcp__local` and once without it.
