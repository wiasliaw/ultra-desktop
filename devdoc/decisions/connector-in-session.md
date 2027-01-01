# Use a new local server in the same chat

Date: 2026-12-24. Status: decided. The model part waits for the acceptance run of the product owner.

Read this document before you change how the agent gets the tools of a connector. It answers one question: the agent creates a local server during a chat (see [`local-server.md`](local-server.md)). How does it call the tools of that server at once, without a new chat?

Code references are to commit `cdebca9`.

## Decision

All tools of all local servers go on one MCP server with the name `local`. That server exists from the start of each session, also when it has no tool. When the list of tools changes, the app sends the MCP notification `notifications/tools/list_changed`. Claude Code then reads the list again.

This is candidate A. It gets one addition, because no model took part in the measurements: the `ultra` server gets the tool `server_call`. The agent uses it when a new tool does not reach it. Candidate A does the work, and `server_call` is only the fallback.

What happens in a chat:

1. The agent calls `server_create`, and the user approves the server.
2. The app starts the server, adds its tools to `local` and sends the notification.
3. The app waits until Claude Code has read the list again, for at most 2 seconds. Only then does it answer `server_create`. Without this wait, the next request to the model can leave before Claude Code has the new list. The wait counts only a `tools/list` request that arrives after the notification, because an earlier request can still be open. An update of a server that changes its tools uses the same wait.
4. The answer lists each new tool: its name on `local`, its connector id, its plain name and its input schema. It also says: when you do not have this tool, call `server_call` with the connector id, the plain tool name and the arguments.
5. The agent calls the tool, in the same answer to the user.

The fallback needs no detection and no action of the user. The agent has everything for `server_call` in the answer of step 4.

## The candidates

| | How | Result |
|---|---|---|
| A | All tools of local servers are on one MCP server that exists from the start. The app announces each change. | **Adopted**, with `server_call` as the fallback |
| B | The `ultra` server gets two fixed tools: one lists the tools of local servers, one calls them. | Lost as the main path. Its call tool is the fallback. |
| C | The app opens a new session with the new server list and hands the conversation to it. | Lost |
| D | The app sends ACP `session/resume` for the same session with a longer server list. Claude Code starts again with the new list. | Lost for local servers. It is an option for remote connectors. |

Candidate D is new. The adapter source showed it during this work.

## Names

The tool `add` of the local server `notes` has the name `notes__add` on the server `local`. Two rules meet here:

- **The reference in an artifact manifest does not change.** It stays `{connector: "notes", tool: "add"}`. The long name exists only between the app and Claude Code. The endpoint splits it at the first `__` before it does anything else, so the approval, the tool card and the artifact see the connector id and the plain tool name. The split is safe, because a connector id has only `a-z`, `0-9` and `-` (`packages/mcp-gateway/src/connector-id.ts:4`).
- **Local servers are the one exception to a rule of milestone 1.** The rule: each connector is its own MCP server on the agent endpoint, and its tool names have no prefix. `providerFor` in `packages/mcp-gateway/src/agent-endpoint.ts` (lines 108 to 111) does this. Remote connectors keep the rule.

The agent can now confuse the two forms. The current instructions say that the connector id is the MCP server name (`apps/desktop/src/main/agent-instructions.ts:7`, `apps/desktop/src/main/artifact-service.ts:51`). For a local server that is wrong, so both texts must change. The check of the manifest already refuses an unknown connector and lists the valid ids.

Claude Code leaves out a tool when its full name is longer than [128 characters](https://code.claude.com/docs/en/mcp#tools-with-names-longer-than-128-characters). `mcp__local__`, a connector id of 32 characters and `__` use 46. The app must refuse a local server with a tool name longer than 82 characters.

## What the build must add

The endpoint cannot send a notification today, for three reasons:

- It declares `{ tools: {} }` without `listChanged` (`packages/mcp-gateway/src/agent-endpoint.ts:175`). Claude Code then opens no stream for notifications. Measurement 1 shows it.
- It makes a new MCP handler for each request (lines 105 and 195). A notification reaches only the streams of the same handler.
- No function of the endpoint starts a notification.

In the gateway:

1. Serve the route `local` at all times, and return it from `servers()` also when it has no tool. Each local server is on `local` only, also one that exists before the chat starts. It gets no route of its own and no entry of its own in `servers()`. When one local server fails to list its tools, `local` leaves out that server and logs it. One broken server must not fail the list of all. When that server lists its tools again, the app sends the notification, or its tools stay away for the rest of the chat.
2. Declare `listChanged: true` for `local`, and keep one handler for it as long as the endpoint lives. `createMcpHandler` of the MCP package in use has `notify.toolsChanged()` for this. The scenario `kept-handler` of the spike uses it.
3. Send the notification when a local server starts, stops or changes its tools.
4. Send `server_call` through the same code as a call on `local`. **It must not run as a normal `ultra` tool.** The app allows each `ultra` call without a question (`apps/desktop/src/main/chat-service.ts:107`), so a write would skip the approval. `server_call` accepts only the id of a local server. It refuses the id of a remote connector until the work on remote connectors is decided.
5. **Decide read-only at the time of the call, from the server version that runs.** Today the endpoint takes `readOnlyHint` from the list that Claude Code read last (`agent-endpoint.ts:136` to `:141`), and the chat lets a read-only call through before it looks at an approval (`chat-service.ts:115`). `server_call` exists for the case where Claude Code did not read the list again, so that mark is stale in exactly that case. After an approved update that adds an upstream write tool, a write would run without a card. For a call on `local` and for `server_call`, the endpoint must look up the tool and the mark that the app derives (decision 5 of `local-server.md`) in the running version of the server. Four details belong to this item:
   - The call must run on the version that was checked. The present check compares only the URL of the connector (`agent-endpoint.ts:147` to `:148`), and a local server has no URL.
   - The derived mark depends on the read-only marks of the upstream tools. Do not store it with the version. Derive it from the present list of the upstream connector.
   - The gateway listing must carry the derived mark, so that artifacts use it too. Today `artifact-service.ts` (lines 126 and 187 to 193) trusts the mark that a connector gives its tools.
   - When the running version does not have the tool, or the server needs an approval or failed its start, refuse the call before any approval card. A server that the app ended at a limit has the state "stopped", and the next call starts it again: see [`server-service.md`](server-service.md). This sentence said "or the server is stopped" before that document defined the states.
6. Items 4 and 5 each need a test that fails when the protection breaks. For item 5: an approved update adds an upstream write tool, Claude Code still has the old list, and the call must show an approval card.
7. Pass on only the known fields of a tool, and never its `_meta`. The field `anthropic/requiresUserInteraction` makes Claude Code [ask before each call](https://code.claude.com/docs/en/mcp#require-approval-for-a-specific-tool), and the app refuses such a question.

In the app:

1. Reserve the id `local` next to `ultra` (`apps/desktop/src/main/index.ts:60`). The reserved ids apply only when a connector is added (`packages/mcp-gateway/src/gateway.ts:109`). The check at the start of the endpoint (`agent-endpoint.ts:72`) covers only the host server, so add `local` there too. A stored connector with the id `local` would share the route.
2. Accept each local server in a chat: one that exists when the chat starts, and one that starts during the chat. Today a chat serves the connectors whose names `servers()` returned at its start (`chat-service.ts:155` to `:157`) and refuses each other connector (`chat-service.ts:111`). A local server is not in that list any more. The approval must bind to the identity and the version of the server, as `local-server.md` says.
3. Do not show "Your connectors changed. Start a new chat to use them." for a local server.

`agent-definition.ts` needs no change. It makes one permission rule for each server that `servers()` returns, so it makes `mcp__local`.

## Measurements

Versions: Claude Code 2.1.358, `@agentclientprotocol/claude-agent-acp` 0.118.0, `@anthropic-ai/claude-agent-sdk` 0.3.347, Node.js 24.22.1, macOS 27.3 (26C62), arm64.

No measurement sent a prompt. Claude Code ran with an empty temporary `HOME` and without a login. The commands are in [`spikes/tools-list-changed/README.md`](../../spikes/tools-list-changed/README.md).

### 1. Claude Code reads the list again while it is idle

Command: `node run.mjs`. The script starts the real adapter with the session options of the app, sends ACP `initialize` and `session/new`, and waits.

The log of the last run. `#3` is the stream for notifications:

```
      5 ms  spike   ACP initialize and session/new
    288 ms  spike   session/new answered
    295 ms  client  #1 POST server/discover [2026-07-28]
    308 ms  server  #1 HTTP 200, stream open
    308 ms  server  #1 result capabilities={"tools":{"listChanged":true}} version=["2026-07-28"]
    311 ms  client  #2 POST tools/list [2026-07-28]
    315 ms  server  #2 HTTP 200, stream open
    315 ms  server  #2 result tools=[]
    390 ms  spike   wait, no change
   1314 ms  client  #3 POST subscriptions/listen {"toolsListChanged":true} [2026-07-28]
   1317 ms  server  #3 HTTP 200, stream open
   1317 ms  server  #3 notifications/subscriptions/acknowledged {"toolsListChanged":true}
   1319 ms  client  #4 POST tools/list [2026-07-28]
   1322 ms  server  #4 HTTP 200, stream open
   1322 ms  server  #4 result tools=[]
  10391 ms  spike   add the tool notes__add, send no notification
  20392 ms  spike   send notifications/tools/list_changed
  20393 ms  server  #3 notifications/tools/list_changed
  20395 ms  client  #5 POST tools/list [2026-07-28]
  20398 ms  server  #5 HTTP 200, stream open
  20398 ms  server  #5 result tools=[notes__add]
  30395 ms  spike   replace notes__add with tasks__list, send the notification
  30396 ms  server  #3 notifications/tools/list_changed
  30419 ms  client  #6 POST tools/list [2026-07-28]
  30420 ms  server  #6 HTTP 200, stream open
  30420 ms  server  #6 result tools=[tasks__list]
  40400 ms  client  #3 closed the stream
  40408 ms  spike   adapter stopped
```

`tools/list` requests in the 10 seconds after each step. Each scenario ran four times with the same counts:

| Scenario | No change | New tool, no notification | First notification | Second notification |
|---|---|---|---|---|
| New MCP revision (2026-07-28), one handler | 1 (request `#4`) | 0 | 1 | 1 |
| Handshake from before that revision | 0 | 0 | 1 | 1 |
| The endpoint of the app, unchanged | 0 | 0 | not possible | not possible |

In the first two runs of each scenario the list started with one tool. In the last two it started empty, as in a chat without a local server.

What the runs prove:

- Of the three possible results, the first one happened: **Claude Code asks again while idle.** In 16 of 16 cases the request came 1 to 24 ms after the notification.
- The notification is the cause. A new tool without a notification led to no request.
- The notification needs a stream that Claude Code opens. In the new MCP revision the stream is a `POST` with the method `subscriptions/listen`. With the old handshake it is a `GET`. Claude Code opened both without help, and only for a server that declares `listChanged: true`.
- In the new revision the stream opens about 1 second after the start. Claude Code reads the list once more right after that (request `#4`), so a change in that second is not lost.

The runs do not prove that the model gets the new tool.

### 2. Claude Code holds the new tool, and the permission rule covers it

Command: `node past-session-new.mjs --past-session-new`. The script opens a query of the Agent SDK that never gets a user message. It sends the control requests `mcp_status`, `list_permission_rules` and `mcp_call` with `check_permissions: true`. The SDK documents `mcp_call` as a call "without a model turn", decided as the model's own call is (`sdk.d.ts:5423` and `:5453`).

| | With the rule `mcp__local` | Without the rule |
|---|---|---|
| Tools before the notification | `notes__add` | `notes__add` |
| Tools after the notification | `notes__add`, `tasks__list` | `notes__add`, `tasks__list` |
| Allow rules in the session | `mcp__local` | none |
| Permission questions for the call of `tasks__list` | 0 | 1 |
| Result of the call | "tasks__list ran" | refused, and the server got no call |

With the rule, the server received the call:

```
   5098 ms  server  #3 notifications/tools/list_changed
   5099 ms  client  #5 POST tools/list [2026-07-28]
   5101 ms  server  #5 result tools=[notes__add, tasks__list]
  10102 ms  spike   mcp_call of the tool that appeared after the start, with check_permissions
  10108 ms  client  #6 POST tools/call tasks__list [2026-07-28]
```

**An `allowedTools` rule for a server covers a tool that appears after the session starts.** The documentation agrees:

- The rule `mcp__puppeteer` "matches any tool provided by the `puppeteer` server" ([permissions](https://code.claude.com/docs/en/permissions#mcp)).
- Claude Code checks allow rules "when Claude attempts a call" ([prompt caching](https://code.claude.com/docs/en/prompt-caching#denying-an-entire-tool)).

The adapter passes the rule on unchanged (`dist/v1/acp-agent.js:8461`).

The rule list also shows that Claude Code denies its tool `ToolSearch` in this setup, because the app turns off all built-in tools. MCP tools then [load at the start of each request](https://code.claude.com/docs/en/mcp#configure-tool-search), with their schemas. This matters for the cost below.

### 3. `session/resume` with a longer server list

Same command, first part. The session started with the server `first` and resumed with `first` and `second`.

```
   5298 ms  spike   ACP session/resume with the servers first and second
   5312 ms  client  first#3 closed the stream
   5382 ms  client  first#5 POST server/discover [2026-07-28]
   5382 ms  client  second#1 POST server/discover [2026-07-28]
   5387 ms  client  second#2 POST tools/list [2026-07-28]
   5388 ms  server  second#2 result tools=[list]
   5663 ms  spike   session/resume answered
```

It proves that the running adapter accepts a longer list, stops Claude Code, and starts it with both servers. It took 365 ms in one run.

It does not prove that the conversation survives. No prompt was sent, so there was no conversation. The adapter wrote "has no stored conversation" and started Claude Code a second time with an empty one.

## Costs of the decision

- **Quota.** The next request after a change of the tool list processes the whole conversation again without the prompt cache. The documentation says so for tools that [load at the start](https://code.claude.com/docs/en/prompt-caching#connecting-or-removing-an-mcp-server). A long chat with many changes to a server pays this each time. Not measured.
- **Two forms of one name.** See "Names".
- **One more tool.** `server_call` takes space in each request. It stays also after a good acceptance run, because the stream for notifications can be absent. The documentation says that Anthropic can [turn it off for a server](https://code.claude.com/docs/en/mcp#mcp-client-runtimes) with a remote setting, and that Claude Code can [wait about six hours](https://code.claude.com/docs/en/mcp#notification-streams-on-the-v2-runtime) before it opens a stream again that keeps closing. The MCP package of the app also offers no stream to a client that uses the old handshake.

## Why the others lost

**B, fixed tools only.** It depends on nothing in Claude Code, keeps the prompt cache, and uses the same names as the manifest. It lost because the agent then never gets a real tool for a local server, also in later chats. It sees the schema only as text, and Claude Code cannot tell the model which arguments a call needs. No measurement compares how well a model works with both forms. If the acceptance run shows that new tools do not reach the model, B becomes the main path, and `server_call` is already there.

**C, a new session with the conversation handed over.** The app does not store conversations, so it would have to build that first. The new session reads the old conversation as text, which uses quota. Candidate D does the same with less, because Claude Code stores the conversation itself.

**D, `session/resume`.** It cannot meet the goal. The agent creates the server in the middle of its answer. The adapter source shows that a restart of the session cancels a running answer (`dist/v1/acp-agent.js:8129` and `:6274`). The agent would need a new message from the user before it can call the tool. The resume itself sends no prompt. The tool list changes, so the next request has the same quota cost as in A.

**The tools of local servers on the `ultra` server.** This saves one server. It lost because the app trusts each call on `ultra`. Code that the agent wrote would share that trust, and only a check inside the server would separate them.

## Remote connectors

**Yes, the same approach lets a remote connector be used without a new chat.** Claude Code sees a server that it already has, a list that changed, and a rule that covers the server. It does not see where the app sends the call. The endpoint could list the tools of a connector that the user adds during a chat in the same way, with the connector id as the prefix. `server_call` would work for it too.

The cost is the naming rule. The same tool would be `linear__create_issue` on the shared server in this chat, and `create_issue` on its own server in the next chat.

Candidate D has no such cost: each connector keeps its own server, and the new permission rule comes with the new list. A user adds a connector between two answers in most cases, so the restart does not hurt there. One open point decides it: whether the conversation survives the restart. Test D with a real model first when this work starts.

Nothing here is built for remote connectors. Until then the notice "Start a new chat to use them" stays for them.

## What only a real model can confirm

Three points:

1. The model gets the new tool in the same answer. The documentation says that the new definitions are in [the next request](https://code.claude.com/docs/en/prompt-caching#connecting-or-removing-an-mcp-server).
2. The model uses `server_call` when it does not have the tool.
3. The model writes `{connector: "notes", tool: "add"}` in an artifact manifest, and not the long name.

Add this step to `pnpm acceptance` when the local server exists. Points 1 and 3 are in it. Point 2 shows only when point 1 fails.

**Step: the agent creates a local server and uses it in the same answer.**

The script sends one message:

> Create a local server named "Acceptance notes" with two tools: `add` stores a note, `list` returns all notes. Then, in this same answer, add the note "acceptance 1" and list the notes. After that, build an artifact that shows the list.

What the owner does. The script asks in the terminal and then answers in the app itself. Today `ask` in `apps/desktop/acceptance/flow.ts` does this for the **Allow once** cards only. The new step must add the approval screen of the server and the approval of the artifact tools in the same way. The owner answers yes to each question:

1. the approval of the server
2. the card for `add`, and the card for `list` when one appears
3. the tools of the artifact

A card for `list` appears when the model did not mark `list` as read-only. That is not a failure.

What must appear, without a second message and without a new chat:

- a card for `add` and a card for `list`, both on "Acceptance notes" and both "Succeeded"
- "acceptance 1" in the answer and in the artifact
- no notice "Start a new chat to use them"

The script must print how each call arrived: `local` or `server_call`. The endpoint knows it.

| What the owner sees | Meaning |
|---|---|
| Both cards, and the script prints `local` | The decision holds. |
| Both cards, and the script prints `server_call` | The fallback works, and the new tool did not reach the model. Record it here and make B the main path. |
| The agent says that it has no such tool, or asks for a new chat | Both paths failed. This blocks the milestone. |
| The agent says that a call was refused, and no card asked the owner | The permission rule did not cover the call. The log of the app has "refused a permission request". |
| The artifact is refused because "local" is not a connector, and the agent does not correct it | The instructions about names are not clear enough. |

## Limits of the evidence

- No model took part. Each statement about the model is from the documentation or is a guess that the acceptance step tests.
- The rule in `AGENTS.md` stops at ACP `session/new`. Measurement 1 stays inside that limit. Measurements 2 and 3 go past it. The owner agreed to them on 2026-12-24, with the empty temporary `HOME` and without a prompt. The session that holds this agreement ran them, once. The author of this document checked the complete output.
- Each notification arrived while Claude Code was idle. Whether it reads the list again during a running tool call, such as `server_create`, is not measured. If it does not, the wait of step 3 ends after 2 seconds and the chat goes on.
- That the adapter cancels a running answer on a resume comes from its source. No answer was running in measurement 3.
- Measurement 2 used the Agent SDK directly, without the adapter.
- Claude Code had no login. With a login it can get other remote settings from Anthropic, and one such setting can turn off the stream for notifications.
- The spike ran the adapter with Node.js. The app runs it with Electron as Node.js.
- The results are for Claude Code 2.1.358. The app uses the version on the machine of the user.
- The limit of 2 seconds for the wait is a choice. The longest measured time was 24 ms.
