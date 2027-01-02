# Session config options spike (P1)

This spike answers prototype P1 of the change `rework-app-shell`. P1 asks whether the real ACP adapter reports the model and effort options after `session/new` with no prompt, and whether it accepts new values. The spike is not product code.

**Answer.** Yes. With no login and no prompt, the `session/new` answer of `@agentclientprotocol/claude-agent-acp` 0.118.0 holds a `model` option with five values and an `effort` option with six values, and `session/set_config_option` sets both and reports the new values back.

One result changes the build. A `session/resume` answer reports `model` and `effort` as `default` again, not the values that the client set. The client must send both values in the `configOptions` of each `session/resume`. See [Resume resets the model and the effort](#resume-resets-the-model-and-the-effort).

## Run

Requirements:

- Node.js 24 or later.
- Claude Code 2.1.358 or later on `PATH`. It needs no login.
- `pnpm install` in the repo root. The script loads the adapter from `apps/desktop` and the MCP server package from `packages/mcp-gateway`.

```sh
pnpm install
node spikes/session-config-options/run.mjs
```

A run takes about 30 seconds.

## What `run.mjs` does

The script sends no prompt. Its `request` function refuses each ACP method other than `initialize`, `session/new`, `session/set_config_option` and `session/resume`.

1. It makes an empty `HOME` and an empty workspace in a new folder under the system temp folder. The adapter and Claude Code get only `PATH`, `TMPDIR`, `LANG`, `HOME`, `DISABLE_AUTOUPDATER` and `CLAUDE_CODE_EXECUTABLE`. The script stops when `claude auth status --json` reports a login under that `HOME`.
2. It starts two MCP servers over HTTP on `127.0.0.1`, `alpha` and `beta`, with one tool each. They use `createMcpHandler` with `responseMode: "sse"`, as the agent endpoint of the app does.
3. It starts the adapter and sends `initialize` and `session/new` with the server `alpha` and the session options of the app (`claudeCodeDefinition` in `apps/desktop/src/main/agent-definition.ts`). It prints the config options.
4. It sets the model and then the effort with `session/set_config_option`, and prints the values in each answer. It also sends an effort that the option does not offer.
5. It sends `session/resume` of the same session 7 times, with the server list `[alpha, beta]` and `[alpha]` in turn, and 1.5 seconds between two requests. Then it sends one resume with the same list as the one before, and one resume with `configOptions`.
6. It starts the adapter 7 more times, each time as a new process, and times the spawn to the `session/new` answer.
7. It times `node -e 0`, `node <adapter> --version` and `claude --version`, 5 runs each.
8. It sends `session/resume` of the session to a new adapter process.
9. It writes each JSON-RPC line in both directions, with a timestamp, to `acp-exchange.log`, and scans that file for tokens and account data.

The script writes only `acp-exchange.log` in this folder and the new temp folder. It deletes nothing.

## Output

The output of the run that wrote the committed `acp-exchange.log`:

```text
P1: session config options of the real ACP adapter. The spike sends no prompt.
Claude Code 2.1.358 (Claude Code), @agentclientprotocol/claude-agent-acp 0.118.0, Node.js v24.22.1, Darwin 27.3.0
12 cores, load average 3.30 5.67 4.46
Temporary folder: /var/folders/yd/hvm2g9557b5199zskz0g6vcc0000gn/T/p1-session-config-options-CWO4qk
claude auth status under the temporary HOME: loggedIn=false

== 1. session/new, no prompt ==
initialize: protocolVersion 1, sessionCapabilities.options {}, authMethods []
session 2b861cc6-b691-460c-bcd9-3d9b12a0332b: config options model, effort, ultracode, mode
Model list (current: default):
  default                  Default (recommended) | Opus
  opus                     Opus 5.6 | Opus 5.6 · For complex work and everyday tasks · $4/$20 per Mtok
  fable                    Fable 5.2 | Fable 5.2 · For your toughest challenges · $8/$40 per Mtok
  sonnet                   Sonnet 5.6 | Sonnet 5.6 · Most efficient for simpler tasks · $2/$10 per Mtok
  haiku                    Haiku 5.5 | Haiku 5.5 · Fastest for quick answers · $0.10/$0.50 per Mtok ($0.50/$2.50 for prompts over 100k)
Effort list (current: default): default, low, medium, high, xhigh, max

== 2. session/set_config_option ==
set model = opus (4 ms) -> adapter reports model=opus, effort=default, effort levels default, low, medium, high, xhigh, max
set effort = high (2 ms) -> adapter reports model=opus, effort=high
set effort = not-a-level -> error -32602 Invalid params: Invalid value for config option effort: not-a-level
Notifications so far: _auth/status_update, auth/status_update, available_commands_update

== 3. G2 (b): session/resume with another MCP server list, in the running adapter ==
resume 1 [alpha, beta]: 384 ms; model=default effort=default; failed --resume attempt 323 ms, then a fresh start (sdk-initialize 56 ms); MCP POST requests up to 500 ms after the answer: alpha 4 (at 93, 98, 393, 398 ms from the request), beta 4
resume 2 [alpha]: 439 ms; model=default effort=default; failed --resume attempt 359 ms, then a fresh start (sdk-initialize 74 ms); MCP POST requests up to 500 ms after the answer: alpha 4 (at 88, 92, 447, 450 ms from the request), beta 0
resume 3 [alpha, beta]: 382 ms; model=default effort=default; failed --resume attempt 321 ms, then a fresh start (sdk-initialize 58 ms); MCP POST requests up to 500 ms after the answer: alpha 4 (at 92, 96, 393, 397 ms from the request), beta 4
resume 4 [alpha]: 392 ms; model=default effort=default; failed --resume attempt 334 ms, then a fresh start (sdk-initialize 54 ms); MCP POST requests up to 500 ms after the answer: alpha 4 (at 89, 93, 402, 405 ms from the request), beta 0
resume 5 [alpha, beta]: 372 ms; model=default effort=default; failed --resume attempt 309 ms, then a fresh start (sdk-initialize 59 ms); MCP POST requests up to 500 ms after the answer: alpha 4 (at 66, 72, 381, 385 ms from the request), beta 4
resume 6 [alpha]: 386 ms; model=default effort=default; failed --resume attempt 327 ms, then a fresh start (sdk-initialize 55 ms); MCP POST requests up to 500 ms after the answer: alpha 4 (at 71, 74, 396, 399 ms from the request), beta 0
resume 7 [alpha, beta]: 359 ms; model=default effort=default; failed --resume attempt 298 ms, then a fresh start (sdk-initialize 57 ms); MCP POST requests up to 500 ms after the answer: alpha 4 (at 71, 75, 368, 372 ms from the request), beta 4
median 384 ms, max 439 ms, min 359 ms; gap to 2 s: max is 1561 ms under the limit
values after the resumes: model=default effort=default; section 2 set model=opus effort=high
control: resume with the same list as before: 0 ms
resume with configOptions model=fable effort=low: 370 ms -> adapter reports model=fable, effort=low

== 4. G2 (a): spawn of the adapter process to the session/new answer ==
run 0, the first start in the new HOME (section 1): 310 ms
run 1: 291 ms (spawn to initialize answer 221 ms, session/new 69 ms: validate-cwd 0, settings 3, prepare-query 3, sdk-initialize 55, cli-settings 1, models 1, modes 0, agents 0, ultracode 2, register 1); alpha got 2 POST requests up to 500 ms after the answer, at 6, 10 ms from the answer
run 2: 258 ms (spawn to initialize answer 190 ms, session/new 69 ms: validate-cwd 0, settings 3, prepare-query 3, sdk-initialize 54, cli-settings 1, models 1, modes 0, agents 0, ultracode 1, register 1); alpha got 2 POST requests up to 500 ms after the answer, at 7, 9 ms from the answer
run 3: 260 ms (spawn to initialize answer 196 ms, session/new 64 ms: validate-cwd 0, settings 2, prepare-query 3, sdk-initialize 54, cli-settings 1, models 1, modes 0, agents 0, ultracode 1, register 1); alpha got 2 POST requests up to 500 ms after the answer, at 8, 11 ms from the answer
run 4: 265 ms (spawn to initialize answer 197 ms, session/new 68 ms: validate-cwd 0, settings 3, prepare-query 4, sdk-initialize 55, cli-settings 1, models 1, modes 0, agents 0, ultracode 2, register 1); alpha got 2 POST requests up to 500 ms after the answer, at 6, 10 ms from the answer
run 5: 259 ms (spawn to initialize answer 190 ms, session/new 69 ms: validate-cwd 0, settings 3, prepare-query 3, sdk-initialize 57, cli-settings 1, models 1, modes 0, agents 0, ultracode 1, register 1); alpha got 2 POST requests up to 500 ms after the answer, at 6, 9 ms from the answer
run 6: 266 ms (spawn to initialize answer 198 ms, session/new 67 ms: validate-cwd 0, settings 3, prepare-query 3, sdk-initialize 54, cli-settings 2, models 1, modes 0, agents 0, ultracode 1, register 1); alpha got 2 POST requests up to 500 ms after the answer, at 6, 9 ms from the answer
run 7: 256 ms (spawn to initialize answer 188 ms, session/new 67 ms: validate-cwd 0, settings 3, prepare-query 4, sdk-initialize 54, cli-settings 1, models 1, modes 0, agents 0, ultracode 1, register 1); alpha got 2 POST requests up to 500 ms after the answer, at 6, 10 ms from the answer
median 260 ms, max 291 ms, min 256 ms; gap to 2 s: max is 1709 ms under the limit
median of each adapter phase of session/new: validate-cwd 0, settings 3, prepare-query 3, sdk-initialize 54, cli-settings 1, models 1, modes 0, agents 0, ultracode 1, register 1 ms
limiter check, 5 runs each: node -e 0 median 24 ms (34, 23, 26, 23, 24); node <adapter> --version (Node.js start and the module load of the adapter) median 174 ms (175, 172, 174, 174, 181); claude --version median 10 ms (10, 10, 10, 10, 10)

resume of the session in a new adapter process: error -32002 Resource not found after 325 ms (spawn to answer 512 ms)

== 5. Missing options ==
none: the answer to session/new has the model option and the effort option
The adapter reports the two new values: model=opus, effort=high

Raw JSON-RPC log: spikes/session-config-options/acp-exchange.log (95 lines). Secret scan: 0 hits
```

## G2 timing

Goal G2 in `GOALS.md` allows 2 s until the message box of a returned session accepts a message. Both numbers below are adapter times without the app. The e2e test of G2 measures the app with the fake agent.

| Number | Runs | Median | Max | Gap of the max to 2 s | Median in 6 runs of the script on 2027-01-02 |
|---|---|---|---|---|---|
| (a) Spawn of the adapter process to the `session/new` answer | 7 | 260 ms | 291 ms | 1709 ms under | 255 ms to 277 ms |
| (b) `session/resume` with another MCP server list, request to answer, in the running adapter | 7 | 384 ms | 439 ms | 1561 ms under | 377 ms to 402 ms |

### What (a) includes and what limits it

(a) includes the start of Node.js, the module load of the adapter, `initialize`, and `session/new` with one start of Claude Code. Run 0 is the first start in the new `HOME`, and is not in the median. In the 6 runs of the script it took 248 ms to 373 ms, up to about 100 ms more than the later runs.

- The spawn to the `initialize` answer takes about 195 ms of the 260 ms. `node <adapter> --version` loads the same modules and exits, and takes 174 ms to 224 ms. `node -e 0` takes 24 ms to 33 ms. So the load of the adapter's JavaScript modules is most of the time, not the start of Node.js.
- `session/new` takes about 68 ms. The adapter phase `sdk-initialize`, from the start of Claude Code to its `initialize` answer, takes 54 ms to 57 ms of it.
- The number does not include the MCP connection. Claude Code sends its first request to `alpha` 6 ms to 8 ms after the `session/new` answer.

### What (b) includes and what limits it

(b) includes the end of the old Claude Code process, a failed start of Claude Code with `--resume`, and a fresh start of Claude Code. The session never got a prompt, so Claude Code has no stored conversation. The adapter then starts a fresh query with the same session id (`dist/v1/acp-agent.js:1841` to `:1856`).

- The failed `--resume` start takes 298 ms to 359 ms of the 359 ms to 439 ms. Its Claude Code connects to the MCP servers, 66 ms to 93 ms after the request, before it fails. Why it takes about 300 ms to fail is not verified.
- The fresh start takes 54 ms to 74 ms (`sdk-initialize`).
- The resume does happen. Each answer has a new Claude Code behind it. In each run, 4 requests reach `alpha`, and `beta` gets requests only when the list has it. A resume with the same list as before takes 0 ms, because the adapter keeps the session when the fingerprint of the request is the same (`dist/v1/acp-agent.js:8120` to `:8126`).

### What the numbers cannot show

- **A resume after the end of the process.** This is the path of G2. The app ends the agent process of an idle session and resumes the session in a new process. It needs a stored conversation, and only a prompt makes one. The new adapter process answers `-32002 Resource not found` after 325 ms, 512 ms after its spawn. An estimate, not measured, is 195 ms to the `initialize` answer, plus one `--resume` start of Claude Code, plus the load of the conversation. The failed `--resume` start above takes about 300 ms.
- **A login.** The spike ran Claude Code without a login. With a login, Claude Code can get remote settings and other data at its start. The effect on the start time is not verified.
- **Electron.** The app runs the adapter with Electron as Node.js. The spike runs it with Node.js 24.22.1.
- **Load.** The machine ran other programs during the runs, with a load average of 3.1 to 5.4 on 12 cores. The slowest single run of (a) in the 6 runs of the script took 406 ms, with an `sdk-initialize` of 146 ms.

## Raw log excerpts

Each line of `acp-exchange.log` is `<time> <adapter process> <direction> <JSON-RPC message>`. The adapter process `main` runs sections 1 to 3. `spawn-1` to `spawn-7` run section 4, and `cold-resume` runs the last resume. The excerpts are lines of the committed log, not changed. The log has 95 lines. It leaves out nothing of the exchange. The `available_commands_update` notifications are about 10 KB each and are not in the excerpts.

`initialize`:

```text
2027-01-02T08:11:18.784Z main client->agent {"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":1,"clientCapabilities":{"fs":{"readTextFile":false,"writeTextFile":false},"terminal":false}}}
2027-01-02T08:11:19.022Z main agent->client {"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1,"agentCapabilities":{"_meta":{"claudeCode":{"promptQueueing":true},"authStatus":{}},"promptCapabilities":{"image":true,"embeddedContext":true},"mcpCapabilities":{"http":true,"sse":true,"acp":true},"auth":{"logout":{},"status":{}},"quota":{},"providers":{},"loadSession":true,"sessionCapabilities":{"additionalDirectories":{},"close":{},"delete":{},"fork":{},"list":{},"options":{},"resume":{},"status":{},"systemPrompt":{"mode":{"override":{}}},"title":{}}},"agentInfo":{"name":"@agentclientprotocol/claude-agent-acp","title":"Claude Agent","version":"0.118.0"},"authMethods":[],"_meta":{"sessionRead":{"supported":true},"steering":{"supported":true}}}}
```

`session/new`, and the two notifications that come before its answer:

```text
2027-01-02T08:11:19.022Z main client->agent {"jsonrpc":"2.0","id":2,"method":"session/new","params":{"cwd":"/var/folders/yd/hvm2g9557b5199zskz0g6vcc0000gn/T/p1-session-config-options-CWO4qk/workspace","mcpServers":[{"type":"http","name":"alpha","url":"http://127.0.0.1:62459/mcp","headers":[]}],"_meta":{"systemPrompt":{"append":"You run inside a spike."},"claudeCode":{"options":{"tools":[],"settingSources":[],"strictMcpConfig":true,"allowedTools":["mcp__alpha"]}}}}}
2027-01-02T08:11:19.071Z main agent->client {"jsonrpc":"2.0","method":"_auth/status_update","params":{"authStatus":{"kind":"none","label":"Not logged in"}}}
2027-01-02T08:11:19.072Z main agent->client {"jsonrpc":"2.0","method":"auth/status_update","params":{"state":"unauthenticated"}}
2027-01-02T08:11:19.093Z main agent->client {"jsonrpc":"2.0","id":2,"result":{"sessionId":"2b861cc6-b691-460c-bcd9-3d9b12a0332b","modes":{"currentModeId":"auto","availableModes":[{"id":"default","name":"Manual","description":"Always ask before making changes"},{"id":"acceptEdits","name":"Accept edits","description":"Automatically accept all file edits"},{"id":"plan","name":"Plan","description":"Create a plan before making changes"},{"id":"auto","name":"Auto","description":"Claude handles permission decisions"},{"id":"bypassPermissions","name":"Bypass permissions","description":"Accepts all permissions"}]},"configOptions":[{"id":"model","name":"Model","description":"AI model to use","category":"model","type":"select","currentValue":"default","options":[{"value":"default","name":"Default (recommended)","description":"Opus"},{"value":"opus","name":"Opus 5.6","description":"Opus 5.6 · For complex work and everyday tasks · $4/$20 per Mtok"},{"value":"fable","name":"Fable 5.2","description":"Fable 5.2 · For your toughest challenges · $8/$40 per Mtok"},{"value":"sonnet","name":"Sonnet 5.6","description":"Sonnet 5.6 · Most efficient for simpler tasks · $2/$10 per Mtok"},{"value":"haiku","name":"Haiku 5.5","description":"Haiku 5.5 · Fastest for quick answers · $0.10/$0.50 per Mtok ($0.50/$2.50 for prompts over 100k)"}]},{"id":"effort","name":"Effort","description":"Available effort levels for this model","category":"thought_level","type":"select","currentValue":"default","options":[{"value":"default","name":"Default"},{"value":"low","name":"Low"},{"value":"medium","name":"Medium"},{"value":"high","name":"High"},{"value":"xhigh","name":"Xhigh"},{"value":"max","name":"Max"}]},{"id":"ultracode","name":"Ultracode","description":"Dynamic workflows on every task, at any effort level","category":"model_config","type":"select","currentValue":"off","options":[{"value":"on","name":"On"},{"value":"off","name":"Off"}]},{"id":"mode","name":"Mode","description":"Session permission mode","category":"mode","type":"select","currentValue":"auto","options":[{"value":"default","name":"Manual","description":"Always ask before making changes"},{"value":"acceptEdits","name":"Accept edits","description":"Automatically accept all file edits"},{"value":"plan","name":"Plan","description":"Create a plan before making changes"},{"value":"auto","name":"Auto","description":"Claude handles permission decisions"},{"value":"bypassPermissions","name":"Bypass permissions","description":"Accepts all permissions"}]}]}}
```

`session/set_config_option` for the model, the effort, and an effort that the option does not offer:

```text
2027-01-02T08:11:19.093Z main client->agent {"jsonrpc":"2.0","id":3,"method":"session/set_config_option","params":{"sessionId":"2b861cc6-b691-460c-bcd9-3d9b12a0332b","configId":"model","value":"opus"}}
2027-01-02T08:11:19.097Z main agent->client {"jsonrpc":"2.0","id":3,"result":{"configOptions":[{"id":"model","name":"Model","description":"AI model to use","category":"model","type":"select","currentValue":"opus","options":[{"value":"default","name":"Default (recommended)","description":"Opus"},{"value":"opus","name":"Opus 5.6","description":"Opus 5.6 · For complex work and everyday tasks · $4/$20 per Mtok"},{"value":"fable","name":"Fable 5.2","description":"Fable 5.2 · For your toughest challenges · $8/$40 per Mtok"},{"value":"sonnet","name":"Sonnet 5.6","description":"Sonnet 5.6 · Most efficient for simpler tasks · $2/$10 per Mtok"},{"value":"haiku","name":"Haiku 5.5","description":"Haiku 5.5 · Fastest for quick answers · $0.10/$0.50 per Mtok ($0.50/$2.50 for prompts over 100k)"}]},{"id":"effort","name":"Effort","description":"Available effort levels for this model","category":"thought_level","type":"select","currentValue":"default","options":[{"value":"default","name":"Default"},{"value":"low","name":"Low"},{"value":"medium","name":"Medium"},{"value":"high","name":"High"},{"value":"xhigh","name":"Xhigh"},{"value":"max","name":"Max"}]},{"id":"ultracode","name":"Ultracode","description":"Dynamic workflows on every task, at any effort level","category":"model_config","type":"select","currentValue":"off","options":[{"value":"on","name":"On"},{"value":"off","name":"Off"}]},{"id":"mode","name":"Mode","description":"Session permission mode","category":"mode","type":"select","currentValue":"auto","options":[{"value":"default","name":"Manual","description":"Always ask before making changes"},{"value":"acceptEdits","name":"Accept edits","description":"Automatically accept all file edits"},{"value":"plan","name":"Plan","description":"Create a plan before making changes"},{"value":"auto","name":"Auto","description":"Claude handles permission decisions"},{"value":"bypassPermissions","name":"Bypass permissions","description":"Accepts all permissions"}]}]}}
2027-01-02T08:11:19.097Z main client->agent {"jsonrpc":"2.0","id":4,"method":"session/set_config_option","params":{"sessionId":"2b861cc6-b691-460c-bcd9-3d9b12a0332b","configId":"effort","value":"high"}}
2027-01-02T08:11:19.099Z main agent->client {"jsonrpc":"2.0","id":4,"result":{"configOptions":[{"id":"model","name":"Model","description":"AI model to use","category":"model","type":"select","currentValue":"opus","options":[{"value":"default","name":"Default (recommended)","description":"Opus"},{"value":"opus","name":"Opus 5.6","description":"Opus 5.6 · For complex work and everyday tasks · $4/$20 per Mtok"},{"value":"fable","name":"Fable 5.2","description":"Fable 5.2 · For your toughest challenges · $8/$40 per Mtok"},{"value":"sonnet","name":"Sonnet 5.6","description":"Sonnet 5.6 · Most efficient for simpler tasks · $2/$10 per Mtok"},{"value":"haiku","name":"Haiku 5.5","description":"Haiku 5.5 · Fastest for quick answers · $0.10/$0.50 per Mtok ($0.50/$2.50 for prompts over 100k)"}]},{"id":"effort","name":"Effort","description":"Available effort levels for this model","category":"thought_level","type":"select","currentValue":"high","options":[{"value":"default","name":"Default"},{"value":"low","name":"Low"},{"value":"medium","name":"Medium"},{"value":"high","name":"High"},{"value":"xhigh","name":"Xhigh"},{"value":"max","name":"Max"}]},{"id":"ultracode","name":"Ultracode","description":"Dynamic workflows on every task, at any effort level","category":"model_config","type":"select","currentValue":"off","options":[{"value":"on","name":"On"},{"value":"off","name":"Off"}]},{"id":"mode","name":"Mode","description":"Session permission mode","category":"mode","type":"select","currentValue":"auto","options":[{"value":"default","name":"Manual","description":"Always ask before making changes"},{"value":"acceptEdits","name":"Accept edits","description":"Automatically accept all file edits"},{"value":"plan","name":"Plan","description":"Create a plan before making changes"},{"value":"auto","name":"Auto","description":"Claude handles permission decisions"},{"value":"bypassPermissions","name":"Bypass permissions","description":"Accepts all permissions"}]}]}}
2027-01-02T08:11:19.099Z main client->agent {"jsonrpc":"2.0","id":5,"method":"session/set_config_option","params":{"sessionId":"2b861cc6-b691-460c-bcd9-3d9b12a0332b","configId":"effort","value":"not-a-level"}}
2027-01-02T08:11:19.099Z main agent->client {"jsonrpc":"2.0","id":5,"error":{"code":-32602,"message":"Invalid params: Invalid value for config option effort: not-a-level"}}
```

`session/resume` with another server list. The answer reports `model` and `effort` as `default`:

```text
2027-01-02T08:11:20.600Z main client->agent {"jsonrpc":"2.0","id":6,"method":"session/resume","params":{"sessionId":"2b861cc6-b691-460c-bcd9-3d9b12a0332b","cwd":"/var/folders/yd/hvm2g9557b5199zskz0g6vcc0000gn/T/p1-session-config-options-CWO4qk/workspace","mcpServers":[{"type":"http","name":"alpha","url":"http://127.0.0.1:62459/mcp","headers":[]},{"type":"http","name":"beta","url":"http://127.0.0.1:62460/mcp","headers":[]}],"_meta":{"systemPrompt":{"append":"You run inside a spike."},"claudeCode":{"options":{"tools":[],"settingSources":[],"strictMcpConfig":true,"allowedTools":["mcp__alpha","mcp__beta"]}}}}}
2027-01-02T08:11:20.984Z main agent->client {"jsonrpc":"2.0","id":6,"result":{"sessionId":"2b861cc6-b691-460c-bcd9-3d9b12a0332b","modes":{"currentModeId":"auto","availableModes":[{"id":"default","name":"Manual","description":"Always ask before making changes"},{"id":"acceptEdits","name":"Accept edits","description":"Automatically accept all file edits"},{"id":"plan","name":"Plan","description":"Create a plan before making changes"},{"id":"auto","name":"Auto","description":"Claude handles permission decisions"},{"id":"bypassPermissions","name":"Bypass permissions","description":"Accepts all permissions"}]},"configOptions":[{"id":"model","name":"Model","description":"AI model to use","category":"model","type":"select","currentValue":"default","options":[{"value":"default","name":"Default (recommended)","description":"Opus"},{"value":"opus","name":"Opus 5.6","description":"Opus 5.6 · For complex work and everyday tasks · $4/$20 per Mtok"},{"value":"fable","name":"Fable 5.2","description":"Fable 5.2 · For your toughest challenges · $8/$40 per Mtok"},{"value":"sonnet","name":"Sonnet 5.6","description":"Sonnet 5.6 · Most efficient for simpler tasks · $2/$10 per Mtok"},{"value":"haiku","name":"Haiku 5.5","description":"Haiku 5.5 · Fastest for quick answers · $0.10/$0.50 per Mtok ($0.50/$2.50 for prompts over 100k)"}]},{"id":"effort","name":"Effort","description":"Available effort levels for this model","category":"thought_level","type":"select","currentValue":"default","options":[{"value":"default","name":"Default"},{"value":"low","name":"Low"},{"value":"medium","name":"Medium"},{"value":"high","name":"High"},{"value":"xhigh","name":"Xhigh"},{"value":"max","name":"Max"}]},{"id":"ultracode","name":"Ultracode","description":"Dynamic workflows on every task, at any effort level","category":"model_config","type":"select","currentValue":"off","options":[{"value":"on","name":"On"},{"value":"off","name":"Off"}]},{"id":"mode","name":"Mode","description":"Session permission mode","category":"mode","type":"select","currentValue":"auto","options":[{"value":"default","name":"Manual","description":"Always ask before making changes"},{"value":"acceptEdits","name":"Accept edits","description":"Automatically accept all file edits"},{"value":"plan","name":"Plan","description":"Create a plan before making changes"},{"value":"auto","name":"Auto","description":"Claude handles permission decisions"},{"value":"bypassPermissions","name":"Bypass permissions","description":"Accepts all permissions"}]}]}}
```

`session/resume` with `configOptions`:

```text
2027-01-02T08:11:35.827Z main client->agent {"jsonrpc":"2.0","id":14,"method":"session/resume","params":{"sessionId":"2b861cc6-b691-460c-bcd9-3d9b12a0332b","cwd":"/var/folders/yd/hvm2g9557b5199zskz0g6vcc0000gn/T/p1-session-config-options-CWO4qk/workspace","mcpServers":[{"type":"http","name":"alpha","url":"http://127.0.0.1:62459/mcp","headers":[]}],"_meta":{"systemPrompt":{"append":"You run inside a spike."},"claudeCode":{"options":{"tools":[],"settingSources":[],"strictMcpConfig":true,"allowedTools":["mcp__alpha"]}}},"configOptions":[{"configId":"model","value":"fable"},{"configId":"effort","value":"low"}]}}
2027-01-02T08:11:36.197Z main agent->client {"jsonrpc":"2.0","id":14,"result":{"sessionId":"2b861cc6-b691-460c-bcd9-3d9b12a0332b","modes":{"currentModeId":"auto","availableModes":[{"id":"default","name":"Manual","description":"Always ask before making changes"},{"id":"acceptEdits","name":"Accept edits","description":"Automatically accept all file edits"},{"id":"plan","name":"Plan","description":"Create a plan before making changes"},{"id":"auto","name":"Auto","description":"Claude handles permission decisions"},{"id":"bypassPermissions","name":"Bypass permissions","description":"Accepts all permissions"}]},"configOptions":[{"id":"model","name":"Model","description":"AI model to use","category":"model","type":"select","currentValue":"fable","options":[{"value":"default","name":"Default (recommended)","description":"Opus"},{"value":"opus","name":"Opus 5.6","description":"Opus 5.6 · For complex work and everyday tasks · $4/$20 per Mtok"},{"value":"fable","name":"Fable 5.2","description":"Fable 5.2 · For your toughest challenges · $8/$40 per Mtok"},{"value":"sonnet","name":"Sonnet 5.6","description":"Sonnet 5.6 · Most efficient for simpler tasks · $2/$10 per Mtok"},{"value":"haiku","name":"Haiku 5.5","description":"Haiku 5.5 · Fastest for quick answers · $0.10/$0.50 per Mtok ($0.50/$2.50 for prompts over 100k)"}]},{"id":"effort","name":"Effort","description":"Available effort levels for this model","category":"thought_level","type":"select","currentValue":"low","options":[{"value":"default","name":"Default"},{"value":"low","name":"Low"},{"value":"medium","name":"Medium"},{"value":"high","name":"High"},{"value":"xhigh","name":"Xhigh"},{"value":"max","name":"Max"}]},{"id":"fast","name":"Fast mode","description":"Faster responses on supported models","category":"speed","type":"select","currentValue":"off","options":[{"value":"off","name":"Off"},{"value":"on","name":"On"}]},{"id":"ultracode","name":"Ultracode","description":"Dynamic workflows on every task, at any effort level","category":"model_config","type":"select","currentValue":"off","options":[{"value":"on","name":"On"},{"value":"off","name":"Off"}]},{"id":"mode","name":"Mode","description":"Session permission mode","category":"mode","type":"select","currentValue":"auto","options":[{"value":"default","name":"Manual","description":"Always ask before making changes"},{"value":"acceptEdits","name":"Accept edits","description":"Automatically accept all file edits"},{"value":"plan","name":"Plan","description":"Create a plan before making changes"},{"value":"auto","name":"Auto","description":"Claude handles permission decisions"},{"value":"bypassPermissions","name":"Bypass permissions","description":"Accepts all permissions"}]}]}}
```

`session/resume` of the session in a new adapter process:

```text
2027-01-02T08:11:43.896Z cold-resume client->agent {"jsonrpc":"2.0","id":2,"method":"session/resume","params":{"sessionId":"2b861cc6-b691-460c-bcd9-3d9b12a0332b","cwd":"/var/folders/yd/hvm2g9557b5199zskz0g6vcc0000gn/T/p1-session-config-options-CWO4qk/workspace","mcpServers":[{"type":"http","name":"alpha","url":"http://127.0.0.1:62459/mcp","headers":[]}],"_meta":{"systemPrompt":{"append":"You run inside a spike."},"claudeCode":{"options":{"tools":[],"settingSources":[],"strictMcpConfig":true,"allowedTools":["mcp__alpha"]}}}}}
2027-01-02T08:11:44.220Z cold-resume agent->client {"jsonrpc":"2.0","id":2,"error":{"code":-32002,"message":"Resource not found","data":{"sessionId":"2b861cc6-b691-460c-bcd9-3d9b12a0332b"}}}
```

## Findings from the adapter source

Paths are in `node_modules/@agentclientprotocol/claude-agent-acp/dist/` of version 0.118.0.

### Where the two lists come from

- The model rows are the model list of Claude Code's own `initialize` answer, `initializationResult.models` (`v1/acp-agent.js:8744` to `:8745`). The adapter narrows that list only by an `availableModels` allowlist, the managed `deniedModels`, and a provider route (`session-model.js:799` to `:806`, `model-list.js:284` to `:290`).
- The adapter adds the model option only when that list has an entry (`session-config-options.js:111`). An empty list gives no model option (`session-model.js:617` to `:621`).
- The effort levels are `supportedEffortLevels` of the current model row, and only when the row has `supportsEffort` (`session-effort.js:110` to `:111`). Without a level, the adapter adds no effort option (`session-effort.js:134` to `:138`).
- No code of the adapter checks a login before it builds the two options. A logged-in user gets the two options when Claude Code lists models for the account. The list of a logged-in account can differ from the list above. That is not verified.

### Set a value

- `session/set_config_option` checks the value against the option and answers `-32602` for a value that the option does not offer (`session-config-options.js:178` to `:215`). A model value can also be a full model id, which the adapter maps to an option (`session-config-options.js:196` to `:206`). A model that the option does not list goes to Claude Code, which decides (`session-config-options.js:207` to `:209`).
- A model goes to Claude Code with `query.setModel` (`session-config-options.js:256` to `:258`).
- The answer holds all config options with the new values (`v1/acp-agent.js:6428`).
- `session/new`, `session/load` and `session/resume` also accept `configOptions`, a list of `{configId, value}` that the adapter sets before it answers (`v1/acp-agent.js:631` to `:639`, `:942` to `:946`, `initial-config-options.js:41` to `:52`). The entries apply in list order, so the model goes first. An entry with a value that the option does not offer is skipped without an error, and the answer shows the value that stays.

### Resume resets the model and the effort

A `session/resume` with another fingerprint ends the session's query and starts a new one (`v1/acp-agent.js:8110` to `:8148`). The new query does not get the choices of the old one. The adapter restores choices only in `replaceSessionQuery` (`v1/acp-agent.js:9076`). Its callers are a rewind, a sign-out and a provider change (`v1/acp-agent.js:882`, `:1824`, `:9041`). A resume does not call it.

- In the spike, each resume answer reports `model=default` and `effort=default` after the client set `opus` and `high`.
- With a stored conversation, the adapter takes the model of the last answer in the conversation, when no `ANTHROPIC_MODEL` and no `model` setting applies (`session-model.js:637` to `:661`). So a session that got a prompt keeps its model. This comes from the source and is not measured.
- The effort comes from `_meta.claudeCode.options.effort` of the request, else from the settings (`v1/acp-agent.js:8811`). It does not come from the conversation. So on each resume the effort falls back to the settings, and to `default` when the settings have no effort, as in the spike.
- A resume with `configOptions` sets both values in the same request, at no measurable cost. It took 370 ms, against 359 ms to 439 ms without.

This matters for the build. The requirement "The session uses the chosen values" in `openspec/changes/rework-app-shell/specs/model-selection/spec.md` needs the agent to run with the chosen model and effort. Each return to an idle session and each "Reload connectors" is a `session/resume`. Without `configOptions` in that request, the effort of the session falls back to the settings or `default`, and the model of a session with no stored conversation falls back to `default`. So the app must send the stored model and effort in the `configOptions` of each `session/resume`. The fake agent of task 1.4 can reset both values on a resume without `configOptions`, so that an e2e test catches a request without them.

### Other results

- The session has four config options: `model`, `effort`, `ultracode` and `mode`. `design.md` names `effort`, `agent` and `ultracode`. The adapter adds `agent` only when the user configured an agent of their own (`session-config-options.js:133`), and adds `mode` in each session (`session-config-options.js:128`).
- The effort list belongs to the current model (`session-effort.js:135`), so a change of model can change the list. The answer to each `session/set_config_option` has the new list. The spike does not check the list of each model.
- With the model `fable`, the answer has a fifth option, `fast`, because that model supports Fast mode (`session-config-options.js:120` to `:122`).
- The model option has a `default` row, "Default (recommended)", with the description "Opus". The effort option has a `default` row too. The app declares no AIR capability, so the adapter keeps these rows (`session-model.js:234` to `:236`, `session-effort.js:140`).
- `session/options` answers the options that a session would start with, without a session (`v1/acp-agent.js:667` to `:670`). It still starts Claude Code, and ends it after the answer (`v1/acp-agent.js:8822` to `:8824`). The spike does not send it.
- The session starts in the permission mode `auto`, "Claude handles permission decisions". This is outside P1.

## Secret check

The script scans `acp-exchange.log` for API keys, bearer tokens, token fields, email addresses, and account and organization ids, and prints the count. The run above printed 0 hits. A manual check of the log found no account data. The only auth data is `{"kind":"none","label":"Not logged in"}` and `{"state":"unauthenticated"}`. The paths in the log are in the system temp folder.
