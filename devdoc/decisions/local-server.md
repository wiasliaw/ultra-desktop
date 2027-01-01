# The local server

Date: 2026-12-24. Status: decided by the product owner. A prototype in the real app answered the open point of decision 1: a hidden sandboxed frame is feasible. The result is in `devdoc/decisions/server-runtime.md`.

Read this document before you change how a local server runs, what it can reach, or when the app asks the user about it. Each decision lists the options that lost and the reason, so that you can judge a new case without the planning conversation.

## What a local server is

A local server is one JavaScript file and one manifest. The agent writes both. The server provides tools and no UI. The app stores the server, asks the user to approve it, runs it inside the app, and lists it under **Connectors** with a **Local** mark. The agent and the artifacts call its tools in the same way as the tools of a remote connector.

The UI is still the sandboxed HTML artifact of `devdoc/decisions/artifact-form.md`. A complete small tool is two objects: a local server that holds the data and the logic, and an artifact that shows them.

The product owner gave the purpose on 2026-12-24: an artifact must be more than a page to look at. A person who finds a task tedious asks the agent for a tool, and then uses that tool in the app.

## What a local server is for

| Use | Decision | Who decided, and why |
|---|---|---|
| Keep its own data and logic | Yes | Owner. |
| Combine the tools of connectors that the user added | Yes | Owner. |
| Wrap a REST API that has no MCP server | No | Owner. No reason recorded. It follows from "no network". |
| Let another app or MCP client connect to it | No | Owner. No reason recorded. It follows from "no port". |
| Load npm packages at run time, or read and write files | Not now | The owner was not sure. The agent deferred it. A server that needs them cannot run in the chosen sandbox, so this use reopens decision 1. Code from a package that is copied into the one file is plain code and runs. |
| Call another local server | No | Agent. No reason recorded. The owner can overturn it. |

## What a local server can reach

| Thing | Access |
|---|---|
| Files | None |
| Network, DNS, ports | None. The server does not listen on a port. |
| Tokens and other secrets | None |
| Node.js API, Electron API, the API of the app page | None |
| The data of another local server | None |
| Storage | A key-value store from the app, with a size limit: 5,000,000 characters. See `server-service.md` |
| Tools of other connectors | Only the tools that its manifest declares and the user approved |

The same rule is a guard line of the project: code that the agent writes runs only in the sandbox of the app, with no file, no network and no token.

## The five decisions

The agent proposed each chosen option and gave the reasons below. The owner accepted the plan as a whole on 2026-12-24. Where the owner answered a point directly, the text says so.

### 1. Sandbox: a hidden sandboxed frame in the app

The server code runs in the Chromium sandbox that the app already has, in a frame without a visible page. The app starts no OS process for it.

Reason: milestone 1 built and tested this wall for artifacts. Code in the frame tried 14 ways to make a connection and the local listeners received 0. Each protection has a test that fails when the protection breaks. The wall is not specific to macOS.

Cost: no Node.js API, no package loaded at run time, one JavaScript file.

Not verified when the decision was made: a frame without a visible page that runs for a long time, how the app ends code that does not return, and the call path between the frame and the main process. The prototype answers these.

"Hidden sandboxed frame" means a page in the Chromium sandbox that the app manages and that the user does not see. It includes a hidden `iframe` in the main window and a frame in a separate hidden window. It does not include a Node.js process or an Electron utility process that has the Node.js API. The owner confirmed this reading on 2026-12-24. When one of the included forms meets every condition of the prototype, the decision holds.

| Option that lost | Reason |
|---|---|
| Node.js process under macOS Seatbelt (`sandbox-exec`) | It is the fallback, not the first choice. The man page marks `sandbox-exec` as deprecated. The profile language has no public documentation. It exists only on macOS, so the milestone that gives the app to colleagues needs a second sandbox. It is a new wall with none of the tests of milestone 1. Measurements are in the last section. |
| macOS App Sandbox entitlements | They need a signed app bundle and a signed helper. The app starts with `pnpm dev` today. The details come from forum posts only and are not confirmed. |
| Docker | Each user must install Docker. Not tested. |
| Node.js `--permission` | The Node.js documentation says that the permission model gives no security guarantee against malicious code. |
| No sandbox, approval only | It breaks the guard line above. |

A Web Worker inside the frame was not evaluated here. The prototype evaluated it later and chose it: see `server-runtime.md`. Not evaluated: `node:vm`, a JavaScript engine compiled to WebAssembly, Deno, a virtual machine.

The owner named the fallback on 2026-12-24: a Node.js process under macOS Seatbelt, with a new estimate for the work on the runtime. Later on the same day the owner added a rule for the switch. When the prototype shows that no form of hidden sandboxed frame meets a condition, the agent stops and reports which condition failed. The agent does not move to Seatbelt on its own. The owner decides how the later work changes.

### 2. Form: tools only

A local server provides tools. HTML artifacts stay. An artifact declares the tools of a local server in its manifest and the user approves them on the first open, as for any connector.

Reason: milestone 1 verified the HTML artifact. The UI, the approval screen and the isolation of artifacts stay as they are, so the added scope is the smallest.

One part of each approval must change. Today an approval counts for one tool at the URL that the connector pointed at. The artifact approval does this in `isApproved` (`apps/desktop/src/main/artifact-service.ts`). The chat approval "allow for this chat" does it in `authorizeCall` (`apps/desktop/src/main/chat-service.ts`) and in `packages/mcp-gateway/src/agent-endpoint.ts`. A local server has no URL. If each local server gets the same empty URL, one approval covers a tool with the same name on each local server. Both approvals must bind to the identity and the version of the server.

Not decided here: what "version" means, and so which updates of a server end the approval of its tools in an artifact or in a chat. The work on the gateway decides it and records it.

Cost: a complete small tool is two objects.

| Option that lost | Reason |
|---|---|
| The server also provides UI through MCP Apps (`ui://`) | The loading and the approval of artifacts need a rewrite. Deferred, not refused. |
| Local servers replace HTML artifacts | The user sees no difference, and the work of milestone 1 is done again. |
| Both kinds exist and the agent picks one for each request | No reason recorded. The agent preferred tools only for the reason above. |

Place in the app: under **Connectors** with a **Local** mark. The option that lost was a place under **Artifacts**. The owner accepted the proposal of the agent. No reason recorded.

### 3. Lifecycle: the app manages it

1. The agent calls `server_create` with the code and the manifest. The agent has no file system, so the code arrives as a tool argument.
2. The app stores the server and shows the approval screen.
3. After the approval, the app starts the server and registers it as a connector.
4. When the app starts again, it starts each approved server.

Built on 2026-12-28: the start after an approval, the start with the app, and the stop. `server-service.md` says when a server stops and starts again. Not built yet: the approval screen and the registration as a connector.

When the user removes a server, the app deletes the storage and the snapshot of that server. The owner chose deletion.

| Option that lost | Reason |
|---|---|
| The user runs a server by hand and adds its URL as a connector | This path works today for any MCP server. It has no sandbox, so it is outside this milestone. |

Not evaluated: start on the first call, stop when idle, run after the app quits.

### 4. Transport: through the gateway, no port

- The agent calls a local server through the loopback HTTP endpoint that the gateway already has. Each session has one random bearer token.
- An artifact calls it through `ultra.callTool`, as it calls any connector.
- The app talks to the server through a message channel inside the app.

| Option that lost | Reason |
|---|---|
| The server listens on its own loopback port | Any program on the machine can connect to that port. A `curl` outside the sandbox reached a listener inside the Seatbelt sandbox (run 4 in the last section). An agent that connects to the port directly goes around the write approval of the gateway. |
| stdio to a child process | It belongs to the Seatbelt fallback. It opens no port, so the fallback keeps this decision. |

Cost: no other MCP client can connect to a local server.

The earlier rule "no local stdio MCP server" stays. That rule is about the kinds of connector that a user can add. It says nothing about how the app runs code that the agent wrote.

Not evaluated: a Unix domain socket, a token for each server on its own port.

### 5. Approval: before the first run, and again when the reach grows

- Before the first run, the app shows an approval screen. No line of the server code runs before the approval. The tool list on the screen comes from the manifest.
- The screen shows the name and the description, each tool with a mark for "read-only" or "changes data", each upstream tool with the URL of its connector, a fixed line that says the server has no file, no network and no token, and a way to view the code.
- After the agent changes a server, the server stops and needs a new approval in two cases: the list of capabilities grew, or the server has an upstream tool that writes. Other changes do not ask.
- The app derives read-only. A tool is read-only only when the tool says so and the server declares no upstream tool that writes. When a server declares one upstream write tool, each of its tools counts as "changes data".

Costs of this rule. The owner accepted the first one with the plan. The review of this document found the second and the third. The owner saw them on 2026-12-27 and accepted them, so the rule stays. The review of the server store found the fourth on the same day. The owner has not seen it yet.

- A server that uses only its own storage can get new logic without a question to the user. It can affect only its own storage. The snapshot in the next section covers one bad update.
- A server whose upstream tools are all read-only can also get new logic without a question. The new code can pass data that it read from one connector into the arguments of a read-only tool of another connector.
- A tool that erases the storage of its own server can carry the read-only mark, so the agent can call it without an approval card. The derived mark tells the user about upstream systems only.
- The agent can change the mark of a tool after the approval, and the approval stays. The user approves a tool that "changes data", for example one that erases the storage of the server. The agent then marks that tool as read-only and calls it without an approval card. Three things limit this:
  - The tool can change only the storage of its own server.
  - The update that changes the mark saves a snapshot first. The next update replaces that snapshot.
  - A server with an upstream tool that writes needs a new approval at each change.

| Option that lost | Reason |
|---|---|
| Ask at each change | No reason recorded. The agent recommended the rule above and the owner accepted it. |
| Trust the read-only mark that the server gives its tools | The agent can mark a tool read-only and call an upstream write tool inside it. The agent then writes to a real system without an approval in the chat. |

Not evaluated: an approval for each tool, an approval that expires.

## Data

| Decision | Reason |
|---|---|
| Storage is a key-value store with a size limit. | Agent. No reason recorded. The limits and their reasons are in `server-service.md`. The owner can overturn it. |
| **Export data** writes the whole storage of one server to one JSON file. The app writes the file. | The owner asked for a dump, in the sense of a database dump. |
| **Import data** reads such a file into a chosen local server and replaces its data after a confirmation. | The owner asked for a way to move data from one store to another. |
| Before the agent updates a server, the app saves one snapshot. **Restore data** returns to it. Only the latest snapshot is kept. | The owner approved the snapshot and the restore. The agent chose the count of one. No reason recorded. Cost: after two updates in a row, the copy from before the first update is gone. |
| No `migrate` function comes with an update. | The snapshot covers the loss from one bad update. A `migrate` function also needs a version number, a run record and a screen for a failed run. Add it when a real model shows the need. |
| The app does not convert the data of a server. | The agent decides the data format. The app does not know the content. |

The `AGENTS.md` rule against migration code is about the formats of the app. The data of a local server belongs to the user, so export, import and the snapshot do not break that rule.

## Seatbelt measurements, the basis of the fallback

Measured on 2026-12-24 on macOS 27.3 (26C62), arm64, with Node.js 24.22.1 and with Electron 45.6.0 run as Node.js (Node.js 24.23.0).

To repeat the measurement, run `sh spikes/seatbelt-sandbox/run.sh` after `pnpm install`. The script runs the probe under `sandbox-exec` first and without a sandbox last. It writes only in a new folder under the system temp folder and deletes nothing. `spikes/seatbelt-sandbox/README.md` lists each step.

The profile `spikes/seatbelt-sandbox/listen.sb`:

```
(version 1)
(deny default)
(import "bsd.sb")
(allow process-exec (subpath (param "RUNTIME")))
(allow file-read* (subpath (param "RUNTIME")))
(allow file-read* (subpath (param "CODE")))
(allow file-read* file-write* (subpath (param "DATA")))
(allow network-bind (local ip (param "LISTEN")))
(allow network-inbound (local ip (param "LISTEN")))
```

`stdio.sb` is the same profile without the last two lines.

Results of the probe. Node.js and Electron as Node.js gave the same 19 results. Without a sandbox, all 19 were allowed.

| The sandboxed program tries to | Result |
|---|---|
| Listen on its own loopback port | Allowed |
| Connect to another loopback port, where a listener waits | Denied, `EPERM` |
| Look up a host name | Denied, `ENOTFOUND` |
| Connect to a public address | Denied, `EPERM` |
| Read its own code | Allowed |
| Write in its data folder | Allowed |
| Write in its code folder | Denied, `EPERM` |
| Write outside both folders | Denied, `EPERM` |
| Read a file outside both folders | Denied, `EPERM` |
| List the home folder | Denied, `EPERM` |
| Open the login keychain file | Denied, `EPERM` |
| Start `/bin/ls` | Denied, `EPERM` |
| Start `/usr/bin/security` | Denied, `EPERM` |
| Overwrite an existing file named `.CFUserTextEncoding` outside both folders | Allowed |
| Read the size of the login keychain file | Allowed |
| Read `~/.CFUserTextEncoding` | Allowed |
| Read `/etc/passwd` | Allowed |
| List `/` | Allowed |
| Read an environment variable of its parent | Allowed |

After the two sandboxed runs, the only new file was `data/ok.txt`. The empty file `outside/.CFUserTextEncoding`, which the script made before the runs, held 1 byte.

Other runs of the script:

- Run 4: a `curl` outside the sandbox called the sandboxed listener and received `pong`. The sandbox limits what the server does. It does not limit who calls the server.
- Run 5: under `stdio.sb`, Electron as Node.js read `ping` from stdin, wrote to stdout, and got `EPERM` on `listen`. A server over stdio needs no network rule.
- Run 6: Node.js started from a working folder outside the allowed folders fails with `EPERM: process.cwd failed`. Start the process inside its code folder.
- Electron as Node.js prints `task_name_for_pid: (os/kern) failure (5)` at the start and then runs.

What the fallback must add, from the "Allowed" rows:

- `bsd.sb` allows the metadata of each file on the disk: names in `/`, sizes and dates. It also allows the content of `/etc/passwd`.
- `bsd.sb` allows a read and a write of each existing file with the name `.CFUserTextEncoding`, in any folder. The sandboxed program cannot create such a file outside its data folder.
- A profile for real use needs its own rules in place of the `bsd.sb` import, or an accepted leak of metadata and that one writable file name.
- The child process gets the environment of its parent. The app must start it with only the variables that the runtime needs. Electron as Node.js needs `ELECTRON_RUN_AS_NODE=1`.

Not tested:

- The mach services that `bsd.sb` allows.
- Access to the Keychain from native code or through a mach service. The probe covers only the keychain file and the `security` command.
- Limits for CPU and memory.
- A process that the packaged, signed app starts. Each run here started from a shell.

## Limits of the evidence

- The reasons in this document come from one planning conversation on 2026-12-24. The agent gave most of them and the owner accepted the plan. "No reason recorded" marks a choice that nobody argued.
- No local server existed when these decisions were made. No real model wrote one.
- The agent chose three details that the owner can overturn: a local server cannot call another local server, storage is a key-value store with a size limit, and only one snapshot is kept.
- The answer "not sure" of the owner about packages and files comes from the planning conversation of 2026-12-24 and is in no other record.
