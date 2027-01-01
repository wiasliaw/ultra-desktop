# The service that runs local servers

Date: 2026-12-28. Status: built and tested in the real app with programs that we wrote. No real model wrote one.

Read this document before you change when a local server starts or stops, how it stores data, or what the main process takes from it. `local-server.md` has the decisions about what a server is and can reach. `server-runtime.md` has the sandbox.

## Conclusion

**An approved local server now runs.** It starts with the app, keeps its data on the disk, and ends when the app quits. A server without an approval never starts.

The user sees no change yet. No screen approves a server, and neither the agent nor an artifact can call its tools. The agent knows this from its instructions and says so.

## The four states

| State | Meaning | A call |
|---|---|---|
| Needs approval | The user did not approve this version, or a connector that it uses moved to another URL. | Refused. No line of the program runs. |
| Running | The program started and added exactly the tools of its manifest. | Runs. |
| Stopped | The app ended the program at a limit, or its process died. The state has the reason. | Starts the program again with empty memory, and then runs. |
| Error | The start failed: the program threw, it took too long, its tools differ from the manifest, the app cannot use one of its schemas, or the app cannot read its data. The state has the reason. | Refused with the reason, until an update, an import, a restore or a new start of the app. |

The app sends each change of a state to the app window, on one channel. An event has the id, the version, the state and the reason. A removal has only the id.

An error also says who can correct it. The cause "program" is for the agent, with an update. The cause "data" is for the user, with an import or a restore: no update repairs a storage file that the app cannot read. The agent gets a different note for each one.

## What the product owner agreed to

These points were settled on 2026-12-28, before the build:

- After a limit, a server does not start again on its own. The next call starts it. Reason: a program that loops in the background would restart without end.
- "Stopped" and "error" have the meaning of the table above.
- A call names the version of the server that the caller checked. The app refuses it when another version runs.
- The app checks arguments against the `inputSchema` inside the sandbox. The agent wrote the schema, and a pattern in it can run without end.
- An update stops the program before the app copies the data for the snapshot.
- A storage request does not say which server it belongs to. The main process knows that from the window.
- The main process does not parse JSON that a program made.
- The main process sets the pace of storage requests.

## The life of a server

- **Start of the app.** The servers start after the app window loaded, all at the same time. One that fails or hangs does not hold the window or another server. When the app cannot read the list of connectors, only the servers with an upstream tool do not start.
- **Start of a server.** Before the first line of the program runs, the app checks each `inputSchema`: a `pattern` must be valid, and a `$ref` must lead to a part of the same schema. Without this check, the server would run and its calls would fail.
- **One app for each user data folder.** A second app on the same folder ends at once, and the first one shows its window. Each app holds the data of its servers in memory and writes the whole file, so two apps would delete each other's changes. The review saw this happen. The lock belongs to the folder, so a development build with a folder of its own runs beside the app.
- **Update.** The app checks the new content, lets the running call end, stops the program, copies the data into the snapshot, writes the new content, and starts the program when the approval stays. Wrong content changes nothing, and the program runs on. When the app cannot read the storage file, the last good snapshot stays. While an update waits for a running call, no other server can be created or updated. That takes 10 seconds at the most. We accept it, because both would otherwise decide about the same ids at the same time.
- **Export.** The file has a format mark and all entries. The program runs on, because the file on the disk always has each change that the program knows as stored.
- **Import and restore.** The app checks the whole file first. A file with a wrong format changes nothing. A path that is not a normal file, for example a pipe, is refused. Then the program stops, its data changes, and it starts again. A program can hold old data in its variables, so it must not run on. A restore keeps the snapshot, so the user can restore again. An import makes no snapshot.
- **Remove.** The program ends at once, also in a call, and its folder goes away with the code, the approval, the data and the snapshot. A program that is in its start is the exception: the removal waits for the end of the start, for 10 seconds at the most. A folder that lost its manifest can be removed too, and its id is free again.
- **Quit.** All programs end at once. The app has nothing to save, because each `set` is on the disk before the program hears about it.

## Storage

A program has four functions. Each one returns a promise.

| Function | Result |
|---|---|
| `ultra.storage.get(key)` | The value, or `undefined` |
| `ultra.storage.set(key, value)` | Resolves when the value is on the disk. Fails with the reason. |
| `ultra.storage.delete(key)` | Resolves when the key is gone from the disk |
| `ultra.storage.list()` | All keys, sorted |

The data is one JSON file in the folder of the server. Each value is stored as the text of its JSON, so the main process never builds the data of a program.

**The way of a request.** The program asks the page around it. The page has a copy of the data and answers each read itself. Changes wait in the page. The main process asks the page for the next step, writes it, and asks again. One step holds up to 1,000 changes and makes one write of the file. A program cannot send faster than the main process works, because the main process only takes one step at a time. The page still has no preload script and no IPC channel. The main process checks each step again, also its total size, because a program could take over its page.

**The pace.** A program that changes its storage between two calls, for example in a timer, has 10 seconds of work on the disk. After that it gets 1 percent of the time: about two small changes each second. Without this limit, a loop would write for as long as the app runs, and nobody would see it.

- Work during a call or a start never waits and uses none of the 10 seconds. The time limit of the call ends it.
- A change that waits goes on at once when a call begins.
- The program hears about a finished change at once, so a read never waits behind it. Between two calls, a change can wait for the pace. A read after such a change waits with it.
- The 10 seconds belong to the server and not to one run of the program. They come back with the time, at 1 percent, and after an update, an import, a restore or a new start of the app.

The first version counted the work of the calls too. An honest program that awaited 800 changes in each call failed at its third call, with the time limit as the reason.

**A failed write.** The program gets a short reason with the code of the system, for example "The app could not write the storage (ENOSPC)." The full message goes to the log of the app, because it holds the path of the file and with it the name of the user.

## The numbers

The agent chose each number. The product owner can overturn it. All are in `server-limits.ts`, except the last two.

| Limit | Value | Reason |
|---|---|---|
| One start or one call | 10 seconds | Not changed. |
| Memory of one server | 512 MB | Not changed. |
| Answer of one call | 5,000,000 characters | Not changed. The main process does not parse it any more, so its content does no harm. |
| Arguments of one call | 1,000,000 characters | The same as one value of the storage. |
| Arguments of all open calls of one server | 2,000,000 characters | The main process holds their text until the call ends. The watchdog ends all servers when the main process grows by 256 MB. With 11 servers at this limit, it grew by 88 MB for a text of two-byte characters, 95 MB for empty lists and 137 MB for empty objects. Before this limit, 100 calls with 1,000,000 characters each ended all servers. See "Arguments". |
| Open calls of one server | 100 | Each waits up to 10 seconds, so the last one already waits minutes. More calls only fill memory. |
| Data of one server | 5,000,000 characters of keys and values | Each change writes the whole file. At this size a write takes about 7 ms. |
| Keys | 10,000 | A list of all keys stays small, and so does the work for each write. |
| Length of a key | 200 characters | Enough for an id or a path. |
| One value | 1,000,000 characters | One step with a few of them does not hold the main process for long. |
| Requests that wait | 10,000 requests and 5,000,000 characters | One program can store all of its keys at once. More than its whole storage never waits. |
| Changes in one step | 1,000 changes and 5,000,000 characters | One write for many small changes. See the measurements. The size is that of all requests that wait. |
| Work on the disk between two calls | 10 seconds, and 1 percent of the time after that | The same time as for one call. See "The pace". |
| Size of an import file | 30,201,000 bytes | The largest file that an export can have. |

Characters are counted and not bytes, because the count costs nothing in the page.

## What we measured

Apple M4 Pro, 24 GB, macOS 27.3, Electron 45.6.0, built app.

### The answer that is small as text and large as data

`server-runtime.md` left this problem open: five answers with 1.6 million empty lists ended a second server that did nothing. We measured the old code first, to see whether the parse or the transfer does this.

| Answers in a row | Growth of the main process | The second server |
|---|---|---|
| 5 with 1.6 million empty lists, parsed | 312 MB | Lost its memory |
| 5 of the same, not parsed | 16 MB | Kept its memory |
| 60 of the same, not parsed | 85 MB | Kept its memory |
| 600 of the same, not parsed | 67 MB | Kept its memory |
| 60 texts of 4.9 million characters, parsed | 115 MB | Kept its memory |
| 60 texts of 4.9 million characters, not parsed | 106 MB | Kept its memory |
| 3,000 of the same, not parsed | 106 MB | Kept its memory |
| 1,000 texts of 4.9 million two-byte characters, not parsed | 143 MB | Kept its memory |

The parse does it. Without the parse the growth stays below the 256 MB at which the watchdog acts, also after thousands of answers. So the main process gives the answer to its caller as text. The two other options, a lower limit and a limit for a time window, are not necessary. One run for each row.

### Arguments

`callTool` takes the arguments as JSON text, and the page of the server parses them. The first version took an object, made the text itself, and kept the object until the call ended. Each copy of a text needs 1 or 2 bytes for each character. An object needs many times more when it holds many small values, and the limit counts only the characters.

11 servers, each with two open calls of 1,000,000 characters:

| Arguments | Object kept until the end of the call | Only the text kept |
|---|---|---|
| Empty lists | 249 to 525 MB. The watchdog ended all servers | 249 to 344 MB. All calls succeeded |
| Empty objects | 251 to 593 MB. The watchdog ended all servers | 249 to 386 MB. All calls succeeded |
| Text of two-byte characters | 245 to 358 MB. All calls succeeded | 257 to 345 MB. All calls succeeded |

One run for each cell. The review measured the first two cells of the first version. The numbers are the memory of the main process before the calls and at the highest. In the second column the caller built each object once, as a caller that parses a message does, and then kept only the text.

### Reads

The first version sent reads to the main process too. A program that read one value of 999,000 two-byte characters again and again reached its own limit of 512 MB after 294 reads, in 9.7 seconds. The copies of the values filled its memory faster than Chromium freed them. The page now answers reads from its copy.

| 1,500 reads of a value of 999,000 characters | Through the main process | From the page |
|---|---|---|
| Two-byte characters | Ended after 294 reads | 1.5 seconds, 151 MB |
| One-byte characters | Not finished after 120 seconds | 0.9 seconds, 148 MB |

Cost: the page holds a second copy of the data, at most 5,000,000 characters.

### Changes

| Work in the real app | Time |
|---|---|
| 100 small changes, one after the other | 444 ms |
| 1,000 small changes together | 13 ms |
| 9,000 small changes together | 77 ms |
| 100 small changes, one after the other, with 4,000,000 characters stored | 675 ms |

Without the steps of 1,000 changes, 1,000 changes together would take as long as one after the other: about 4 seconds of the 10 that a call has.

The pace, in the app, with a storage of 4,000,000 two-byte characters:

| A loop of large changes between two calls | Result |
|---|---|
| First 2 seconds | 79 writes |
| 4 seconds, after 14 seconds of the loop | 2 writes |
| A call with 50 awaited changes, before the loop | 1,006 ms |
| The same call while the loop waits | 2,200 ms. The change of the loop that waited goes on, and the two take turns |
| The same call after the loop | 1,045 ms |

A call with 600 awaited small changes, 8 times in a row, took 2.9 to 3.6 seconds each time, in two runs.

A loop that changed four values of 999,000 two-byte characters made the main process grow by 224 MB when each write joined the whole file into one text. That is close to the 256 MB of the watchdog. The app now keeps each entry as bytes and writes the parts. The same loop then grew it by 82 and 99 MB in two runs.

### Start and quit

Ten starts of the app for each column. Median, and the range.

| | No server | 10 approved servers |
|---|---|---|
| App window loaded | 263 (247 to 270) ms | 257 (239 to 275) ms |
| All servers run | | 549 (518 to 586) ms |
| Quit, until the process of the app is gone | 138 (133 to 149) ms | 195 (181 to 204) ms |

- **The lock for one app changes nothing here.** The table is from before the lock. The review measured again with it, on the same machine: the window took 267 and 260.5 ms, and the quit took 145 and 190 ms. Only "All servers run" was slower: 612.5 (577 to 767) ms. The first four times of "Changes" were 12 to 21 percent longer in the same run. We do not know whether the machine or the code is the cause.
- **The window does not wait.** When the servers started together with the window, the window took 390 ms. So they start after it.
- **The quit takes about 57 ms longer with 10 servers.** That is the time that Electron needs to end 10 more processes. Our own code takes 6 to 16 ms of it. We tried to leave the end to Electron, and to kill the processes first: both took the same time.

### A start with full storages

The independent review measured this. Each server held 4,995,000 two-byte characters. An app without a server has about 215 MB.

| Servers | Result | Highest memory of the main process |
|---|---|---|
| 5 | All running | 489 MB |
| 10, three runs | All running | 645, 879 and 725 MB |

The watchdog did not act, but we do not know how far away it was. Look at this again before a user can have more than 10 servers with much data.

### One server

50 starts in 5 runs of the app, with a program of one tool.

| Median (range) | Now | Before this work |
|---|---|---|
| Start, with the write of the approval | 73.5 (70.2 to 104.4) ms | 74 (62 to 81) ms, without that write |
| Memory of its process | 19.5 (19.4 to 19.6) MB | 19.1 (19.0 to 19.2) MB |
| Memory of the whole app for each further server | 22.2 (22.1 to 22.3) MB | 21.6 (21.4 to 21.7) MB |
| Memory of the whole app for the first server | 37.4 (36.1 to 37.7) MB | 27.9 (27.8 to 32.3) MB |

The first server costs more than before. We did not look for the cause. This run also creates and checks the server through the agent tool before the measurement, and the old one did not.

## Protections and their tests

Each test in the app starts the server in the way of the app: the agent tool stores it, the approval function approves it, and the service starts it. A unit test runs no program, and its row says so. We broke each protection once, and the test failed.

| Protection | What we broke | Test that failed |
|---|---|---|
| No run without an approval | The one place that starts a program ignores the approval | "no line of a server runs without an approval" |
| Each server has its own storage | All servers get the storage of the first one | "a server cannot read or write the storage of another server" |
| No network: the session | The request filter and the dead proxy are gone | "the request filter, the dead proxy and the WebRTC policy cover the page of a server" |
| No network: the program | The program keeps `fetch` | "a program gets the language, timers and nothing else of a Worker" |
| No token: the program | The program keeps all names of a Worker | "a server reads no token and gets no API of Node.js, Electron or the app page" |
| No token: the page | The page runs with Node.js and without the system sandbox | "the page of a server allows no source, has no origin, and runs in the sandbox of the system" |
| Number of storage requests | The page takes each request | "the page refuses storage requests that are too many or too large, and they never reach the main process" |
| Size of storage requests | The page takes each size | The same test |
| No parse of an answer | The main process parses each answer | "answers with millions of empty lists do not end another server" |
| The main process checks each step | It takes a step without the check | "refuses a step with …", 8 of 12 unit tests. The other 4 steps fail without the check too |
| No write after a stop | A stop does not wait for the last write | "an update, an import and a restore during a flood of changes leave exactly the data that they should", and a unit test |
| No write after a new page | A new page does not wait for the last write of the old one | "is over before the next page reads the storage", a unit test. The app loads the page more slowly than it writes, so a test in the app does not show it |
| An approval counts only for a URL that the user saw | The approval takes any value that the object gives for the name | "takes no answer for a connector whose id is a name of each object, when the screen showed no URL for it", a unit test |
| No object of the arguments in the main process | The main process builds the arguments and keeps them until the call ends | "the largest arguments that can wait for 11 servers, made of empty lists, do not end a server", and the same with empty objects |
| One app for each user data folder | The second app runs | "a second app on the same user data folder ends, shows the window of the first one, and changes no data" |
| The pace never delays a call | The work of a call counts like any other | "a call that awaits hundreds of changes succeeds each time" |

Network and tokens have several layers. A test of the attack alone passes while one layer still holds, so each layer has a test of its own.

## Programs that try to harm the app

The tests are in `server-floods.spec.ts` and run one after the other. The memory is the most that the main process held since the start of the app, counted by the system. The first row is close to an app that does nothing.

| Test | Highest memory of the main process | What happened |
|---|---|---|
| 26 loops over names that a program must not have | 214 MB | The names do not exist |
| Small reads of the storage | 248 MB | 533,623 reads in 6 seconds, none in the main process |
| Large reads | 248 MB | 9,872 reads |
| Lists of 9,000 keys | 248 MB | 17,586 lists |
| Large changes, one after the other | 326 MB | 241 changes |
| Small changes that nobody awaits | 314 MB | The server ended at its own 512 MB |
| Large changes that nobody awaits | 366 MB | 4,200 changes sent |
| Changes that are too large | 248 MB | 3,133 changes, all refused in the page |
| Large changes for 18 seconds, then calls | 332 MB | The loop got slow, the calls did not |
| A flood of changes, with 4 updates, 4 imports and 4 restores | 315 MB | The storage held exactly the data of the snapshot or the file |
| The largest arguments that can wait, for 11 servers | 345, 344 and 386 MB | Text, empty lists and empty objects. All calls succeeded |
| 10,050 and 50 large requests at once | 243 MB | The page refused what was over the limit |
| 40 answers with 1.6 million empty lists | 293 MB | The second server kept its memory |
| 40 answers of 4.9 million two-byte characters | 342 MB | The second server kept its memory |
| A program that fills its memory | 214 MB | It ended at its limit |
| A program that never ends its start | 220 MB | State "error" after 10 seconds |
| An argument that holds the check of a pattern | 219 MB | The call failed after 10 seconds |
| The page fills the main process on purpose | 511 MB | The watchdog ended the server |
| The main process takes 400 MB on purpose, during a call and a start | 619 MB | The watchdog ended both. Both started again |
| The main process takes 400 MB on purpose, then a server starts | 616 MB | The new server stayed |
| The main thread blocks for 9 seconds on purpose | 223 MB | The watchdog ended the server |

The storage tests fill the storage first, so they begin at about 250 MB.

A program that sends requests and never waits fills its own memory and ends at its limit. A loop that waits runs on in the background, and the app window answered within 23 ms at the slowest. The numbers of this table come from one run, and those of the arguments from a later one.

## Options that lost

| Option | Reason |
|---|---|
| The main process parses answers and has a lower limit for them | The measurement shows that no parse is enough. A lower limit takes something from each honest server. |
| A limit for the volume of answers in a time window | The same. It also adds a state that the user cannot see. |
| An IPC channel for storage | The page of a server must have no channel to the app. A channel also lets the page set the pace. |
| Each `set` writes the file on its own | 1,000 changes together take seconds. See the measurements. |
| `set` resolves before the write, and the app writes later | The app can die in between, and a quit must wait for the write. |
| One file for each key | The snapshot, the export and the restore then need many files in one step. |
| A database such as SQLite | The data is small and one file is easy to copy, read and check. Look at it again when a real server needs more than 5,000,000 characters. |
| `callTool` takes the arguments as an object | The main process can then keep the object by accident, and it did. With text there is no object to keep, and a caller that has the text never builds one. |
| Check the arguments in the main process | A pattern of the agent can hold the main thread. |
| Ajv for the check | It generates code from the schema, and the agent wrote the schema. That code would run in the page, which the program must not reach. `@cfworker/json-schema` 4.1.9 generates no code and has no dependency. |
| Start a server at its first call | The owner decided that servers start with the app. Ten servers cost the window no time. |

## What only a real model can confirm

- Whether it writes `await ultra.storage.get(...)`. Without `await`, a value inside a result becomes an empty object, and no error says so.
- Whether the tools of its manifest match its `ultra.addTool` calls, and whether it corrects the server from the reason that the update returns.
- Whether it adds tools at the top level. A tool that comes after an `await` fails the start with a reason.
- Whether its `inputSchema` accepts the arguments that its own artifacts send.
- Whether it reads the old data after an update. Nothing converts the data.
- Whether 5,000,000 characters and 10 seconds are enough for the servers that it writes.
- Whether it tells the user that a server needs an approval that this version cannot give.

## What the next work must know

### The gateway

- **Call `callTool(id, { tool, args, version })`.** `args` is the JSON text of one object. The page of the server refuses a text that is not JSON. Take `version` from the same `read(id)` that gave the tool list and the read-only mark. When the server changed since then, the app refuses the call, and no line of the new program runs for it.
- **Do not refuse a call because the server is stopped.** The next call is what starts it. The rule of `connector-in-session.md` to refuse a call before an approval card is for "needs approval" and "error".
- **The arguments of all open calls have one limit for each server.** A caller that sends several large calls together gets a refusal and must wait for one of them.
- **Nobody may hold the object of the arguments while a call is open.** The limit counts text. For two open calls with 1,000,000 characters each, the review found 14.5 MB of objects for each server with empty lists and 22 MB with empty objects, and 2.5 to 2.8 MB with only the text. The present code for connectors holds the object in two places. The MCP package builds it from the message, and the handler of `tools/call` in `agent-endpoint.ts` keeps it until the call ends, also while an approval card waits. The chat keeps it in its list until the conversation ends (`chat-service.ts`). So the way from the agent must make the text early, drop the object and store a short form for the chat, or have a limit of its own. An artifact can send the text itself.
- **Limit the calls of one caller.** The pace of the disk work does not limit a caller, because it never delays a change during a call. The review measured this:
  - 100 calls of a tool that does nothing took 150 ms. In that time a loop in the background made 28 changes. That is 187 each second, close to its full speed of 197. Without calls it gets about two.
  - Four servers wrote files of about 12 MB for the 8.5 seconds of a call, two times. A fifth server then needed up to 2.0 seconds for 50 awaited small changes, and 0.2 seconds before. The app window still answered within 24 ms.
  - By reading the code, not measured: 100 open calls of a tool that never ends give its program 100 times 10 seconds of work on the disk at full speed, because each call starts the program again.
- **`callTool` always gives a result.** When the app cannot check the server, for example because the connector list cannot be read, the result is a failure with a reason.
- **The answer is text from a program.** `{ ok: true, json }` holds what the program returned. Do not parse it in the main process, also not to check it or to log it. The process of the server makes the text, so it can be anything, also text that is not JSON. The MCP packages parse what passes through them, so measure this path again with the empty lists.
- **The derived read-only mark does not exist yet.** `read(id)` gives the mark of the agent.
- **An event is the sign for `tools/list_changed`.** An event with a new version, a new state or a removal means that the list can differ. `emit` in `index.ts` is the place.
- **An id can come back.** After a removal, a new server can get the same id. An approval of a tool must bind to the version and not only to the id.

### The screens

- **An event that comes before the window listens is lost.** Read the state first and then follow the events. The service has no function that lists all servers yet.
- **Restore can say that no snapshot exists.** The service has no function that asks this without a restore.
- **Import replaces all data and makes no snapshot.** The screen must ask first.
- **An import checks the form and the sizes, not the values.** When a value is not JSON, `get` fails inside the program.
- **A damaged server can only be removed.** `read` fails for it, and `remove` works, also for a folder without a manifest.
- **An error with the cause "data" needs the user.** Offer an import and a restore there. The agent cannot repair it.
- **A removal and an update can take up to 10 seconds.** See "The life of a server".
- **The path for an export or an import must come from the user**, for example from the system dialog. The functions take any path. Nothing in the app window or the agent tools reaches them today.

### Tools of other connectors

- **The page needs a second kind of request.** Use the same way: the page limits number and size, and the main process asks for the next one. A slow connector must not hold the storage of the same server.
- **The time limit is still open.** A tool that waits for a slow connector loses its 10 seconds.
- **Do not parse in the main process what a connector returns for a program**, unless the size of the data has a limit.
- The tools that a program can call come from the approved manifest. Take the server from the window, as for the storage.

## Limits of the evidence

- We wrote each program. One machine and one macOS version.
- Not tested: a full disk, a disk that is slower than ours, sleep and wake, a signed app, more than 11 servers at once.
- When the path of the storage file is a folder, the state is "error", and the note names an import and a restore. Both fail there, and only a removal helps. The app never makes this state. We did not change this, because a repair would delete a folder that somebody else made.
- A failed write is tested with a folder in the place of the file. The program gets the reason and keeps the old data.
- With a large storage, a loop can still write about 9 MB each second without an end. That is a calculation: 12 MB in 14 ms, and 1 percent of the time. Nothing tells the user about it. During a call there is no limit but the time of the call.
- A removal deletes several files, one after the other. When the app dies in the middle, the server is damaged or its manifest is gone, and the user can remove it again. We tested both states, and not the moment itself.
- The check of a schema at the start does not find each problem. A schema whose parts call each other without end, for example through `allOf`, still fails at the call.
- These tables have no file with the raw results: the answers, the arguments, the reads, the changes with a joined text, the window that started together with the servers (390 ms), our own part of the quit (6 to 16 ms), the full storages, the calls after a loop, and the programs that try to harm the app. The numbers come from the output of single runs. The tests print the arguments and the last two again.
- The development mode now watches each file of the page script. We did not run that mode.
- The table of answers comes from one run for each row, with the code from before this work. The test repeats the first case with 40 answers and the new code.

## How to repeat

Build once from the repo root with `pnpm build`. Each command opens windows.

```
# Start, quit and storage times. Prints one line of JSON for each start of the app.
node devdoc/decisions/server-service/measure.mjs

# The loops and the answers, with the memory of the main process. Run nothing else at the same time.
cd apps/desktop && pnpm test:e2e e2e/server-floods.spec.ts
```

`server-runtime.md` has the command for the start time and the memory of one server.

| File in `devdoc/decisions/server-service/results/` | What it holds |
|---|---|
| `start-and-quit.jsonl` | Start and quit with 0 and 10 servers, and the changes of the storage |
| `start-and-quit-with-lock.jsonl` | The same as the first one, measured by the review with the lock for one app |
| `start-and-memory.jsonl` | Start time and memory of one server |
