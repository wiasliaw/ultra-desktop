# The runtime of a local server

Date: 2026-12-25. Status: answered by a prototype in the real app. This document closes the open point of decision 1 in `devdoc/decisions/local-server.md`.

## Conclusion

**A hidden sandboxed frame is feasible.** The chosen form is a dedicated Web Worker in one hidden window for each server.

This is the second answer. The first form ran the program in the page of the hidden window, and it failed the independent review. "What the review changed" says why.

**Update of 2026-12-28.** The app now starts approved servers and gives them storage. `devdoc/decisions/server-service.md` has the states, the storage, the present limits and new measurements. This document still describes the sandbox. The sections that changed say so, and the measurements here are from the time before that work.

## The chosen form

Each server has one window that the app never shows (`show: false`). The window has a process of its own in the Chromium sandbox, and a session of its own that exists only in memory. Its page starts one Worker, and the program runs in that Worker.

The product owner named two forms as a "hidden sandboxed frame": a hidden `iframe` in the app window, and a frame in a separate hidden window. On 2026-12-27 the owner confirmed that a Worker of the page of a hidden window counts as the second one. The reason: the Worker runs in the same sandboxed process as the page, takes the content policy of the page, ends with the window, and has fewer APIs than the page. It is not a Node.js process and it has no Node.js API.

- **Program.** Code of the app, the kit, runs first in the Worker. It removes each global that is not in a fixed list and each way to evaluate code, and then evaluates the program once. The program keeps the JavaScript language, timers, `URL`, `URLSearchParams`, `TextEncoder`, `TextDecoder`, `atob`, `btoa`, `structuredClone`, `queueMicrotask` and a `console` that does nothing. It has no document, no window, no `fetch`, no storage of the browser and no message channel. Since 2026-12-28 it has `ultra.storage` from the app.
- **Tools.** The program adds each tool with one function: `ultra.addTool('add', ({ a, b }) => a + b)`. A tool can be asynchronous. Its result must be JSON of at most 5,000,000 characters. Since 2026-12-28 the program must add its tools before its first evaluation ends, and exactly the tools of its manifest.
- **Call path.** The main process runs a script in the page with `webContents.executeJavaScript`. The page passes the call to the Worker and gives back one answer. The page has no preload script and no channel to the app.
- **Time limit.** A server does one start or one call at a time, and the others wait. Each one has 10 seconds from the beginning of its turn. The limit covers all of the turn: the start of the page and the program when the server does not run, and the tool. The wait for the turn does not count.
- **Memory limit.** A server whose process holds more than 512 MB ends. The app reads the memory every 100 ms, so the limit is a check and not a ceiling. In the second review a tool that filled one array reached 1.3 GB before its server ended. The check reads resident memory. Memory that macOS compressed does not count, and we did not measure that case.
- **End and restart.** At a limit, the app ends the window and its process. The call that runs fails with the reason. The next call starts the program again with empty memory. A program that fails its start does not start again until an update, an import, a restore or a new start of the app.
- **Watchdog.** A thread beside the main thread ends the processes of all servers in two cases: the main process grew by 256 MB within 10 seconds, or the main thread did not turn for 5 seconds. A server that starts after that counts the growth from zero, because the main process can hold the memory for longer.

The code is `server-runtime.ts`, `server-page.ts` (in the page), `server-worker.js` (the kit), `server-watchdog.ts` and `server-watchdog-thread.ts` in `apps/desktop/src/main`. The network wall is the one of milestone 1: `lockDownSession` and `lockDownWebContents` in `network-lockdown.ts`.

The main process exports the server service from its entry file, and the tests call it there. No page, IPC channel, environment variable or menu reaches it. The service is the only user of the runtime.

### What the form changed in the app

The app assumed that each window shows the app. A hidden window breaks that in three places:

1. `registerIpc` accepted a call from the top frame of any window. The page of a server is a top frame. The check now also asks for the session of the app window.
2. `broadcast` sent chat events and the connector list to each window. It now sends them to the app window only.
3. Electron quits when the last window closes, and a hidden window counts. The app now quits when the app window closes.

## What the review changed

The first form ran the program in the page of the hidden window. Its test looped with `for (;;);` and passed. The review looped over calls that send a message to the main process, and the whole app stopped. The page sends such messages much faster than the main process handles them, and the time limit was a timer in that same main process.

| Body of the tool | First form, measured by the review | First form with only the watchdog | Chosen form |
|---|---|---|---|
| `for (;;);` | Fails after 10.0 s, next call works, 190 MB | Fails after 10.0 s, next call works, 200 MB | Fails after 10.0 s, next call works in 76 ms, 200 MB, main thread blocked for 23 ms |
| A loop over `document.title` | Fails after 25.4 s and 28.5 s, no next answer, 9.0 GB and 6.2 GB | Fails after 13.3 s, next call works, 538 MB, main thread blocked for 13.1 s | Fails after 10.0 s, next call works in 80 ms, 200 MB, main thread blocked for 29 ms |
| A loop over the text of a `<title>` element | No failure after 30 s, 3.6 GB | Fails after 15.2 s, next call works, 557 MB, main thread blocked for 15.0 s | Fails after 10.0 s, next call works in 70 ms, 200 MB, main thread blocked for 16 ms |
| A loop over `window.moveTo` | No failure after 30 s, 3.4 GB | Fails after 16.6 s, next call works, 643 MB, main thread blocked for 13.2 s | Fails after 10.0 s, next call works in 77 ms, 200 MB, main thread blocked for 27 ms |
| A loop over `window.open` | Fails after 14.2 s and 10.7 s, next call fails, 8.1 GB and 7.3 GB | Fails after 1.1 s, next call works, 583 MB | Fails after 10.0 s, next call works in 69 ms, 201 MB, main thread blocked for 21 ms |

The memory is that of the main process. One run for each cell of the last two columns. In the chosen form most of these names do not exist. The tool catches that error and goes on, so the loop does not end by itself.

These loops are examples of a class, so we did not fix them one by one:

- **The watchdog alone is not enough.** It keeps the memory below 700 MB and the next call works. But the main thread still works for 13 to 15 seconds through the messages that arrived before the end, and the app window does not answer.
- **A Worker alone is not enough.** It has no document and no window, which removes the four loops of the review. We then ran 48 loops in a Worker that keeps its globals, and 10 of them still harmed the app.
- **So the chosen form removes the names**, and the watchdog stays for a way that we do not know.

The review also led to these changes:

- One time limit covers the whole turn of a call. In the first form each step had its own 10 seconds, and a call could take 27.1 seconds.
- Calls wait for each other, and the wait does not count. In the first form two calls of 6 seconds at the same time ended a healthy server.
- A program that fails its first start leaves its id free.
- A thrown value without a readable message gives an error answer and does not end the server.
- A server cannot make sound or speak, because no audio API exists in a Worker.

A second review of the chosen form found no blocking problem. It ran the five loops of the first review again and 37 of its own, and the main process held at most 299 MB in them. It found the limits below that this document did not name: an answer that is small as text and large as data, and the memory limit as a check. A page that answers with broken JSON now ends, as each other wrong answer does.

## The ways to reach the main process

We ran 96 loops in the page of a hidden window, the same 96 in a sandboxed child frame of that page, and the 48 that have a meaning there in a Worker that keeps its globals. Each cell shows the most memory that the main process held in 5 seconds, for the worst loop of the row. An idle app holds 186 MB. Bold means harm: the main process grew by more than 200 MB, or the app page waited more than 300 ms for an answer. The script ended a run when the whole app held 2 GB. That ended most of the bold runs early, so a bold number is not the end of the growth.

| Way | Page (first form, no watchdog) | Sandboxed child frame | Worker with its globals | Chosen form |
|---|---|---|---|---|
| Console messages | **1,068 MB** | **1,013 MB** | **937 MB** | `console` does nothing |
| Errors and rejections that nothing handles, `reportError` | **1,596 MB** | **1,614 MB** | **810 MB** | They stay in the Worker |
| `Blob` and blob addresses | **1,180 MB** | **1,180 MB** | **1,032 MB** | No such name |
| `BroadcastChannel` | **981 MB** | **980 MB** | **950 MB** | No such name |
| Nested Workers | **1,234 MB** | **1,186 MB** | **1,309 MB** | No such name |
| Child frames | 321 MB | 323 MB | Does not exist | No document |
| Permission queries | **672 MB** | **691 MB** | **669 MB** | No such name |
| Media queries and video decoders | **861 MB** | **855 MB** | **873 MB** | No such name |
| Title | **787 MB** | 187 MB | Does not exist | No document |
| Window position and size | **740 MB** | 187 MB | Does not exist | No window |
| Window focus and close | 186 MB | 186 MB | Does not exist | No window |
| `window.open`, links to a new window | **1,580 MB** | **1,540 MB** | Does not exist | No window, no document |
| Reload, form submit | **1,426 MB** | **1,441 MB** | Does not exist | No such name, no document |
| Other navigation: address, hash, history, link, `mailto:`, meta refresh | 189 MB | 192 MB | Does not exist | No such name, no document |
| Dialogs: `alert`, `confirm`, `prompt`, `print` | **1,036 MB** | **1,020 MB** | Does not exist | No such name |
| Requests that the content policy blocks: `fetch`, XHR, WebSocket, EventSource, WebTransport, beacon, image, font | 278 MB | 281 MB | 280 MB | No such name |
| `import()` | 274 MB | 278 MB | 274 MB | **Still there.** See below |
| DNS prefetch | **1,471 MB** | **1,457 MB** | Does not exist | No document |
| Full screen, pointer lock, camera, geolocation, clipboard | **689 MB** | **1,014 MB** | Does not exist | No such name |
| Notifications | 186 MB | 187 MB | 186 MB | No such name |
| Device and file choosers | 186 MB | 187 MB | Refused | No such name |
| Downloads | 186 MB | 187 MB | Does not exist | No document |
| Sound and speech | 283 MB | 281 MB | Does not exist | No such name |
| Vibration | **1,567 MB** | **1,315 MB** | Does not exist | No such name |
| Storage, locks, cookies | 186 MB | 187 MB | 186 MB | No such name |
| `MessageChannel`, `postMessage` in the page | 186 MB | 186 MB | 186 MB | No such name |
| Canvas, WebGL, WebGPU | 187 MB | 191 MB | 188 MB | No such name |
| Badge, icon, theme colour, cursor, selection, browser data, WebRTC | 276 MB | 279 MB | Refused | No such name |
| Its own memory: arrays, timers, performance marks | 186 MB | 186 MB | 186 MB | 512 MB, then the server ends |

- **Harm.** 26 loops in the page, 21 in the child frame, 10 in the Worker with its globals, and none of the 96 in the chosen form. In the chosen form the main process held at most 209 MB, its main thread was blocked for at most 35 ms, and each next call succeeded.
- **Blocked requests.** The content policy stops them inside the process of the server, and Chromium sends one console message for each. For `fetch`, beacon and WebTransport the request filter in the main process ran 0 times. For XHR, WebSocket, EventSource, image and font the files hold no count, because those runs ended at 2 GB first.
- **`import()`.** It is part of the language, so no script can remove it. The content policy blocks each address, and Chromium sends one console message to the main process. A tight loop fills the memory of the server to its limit in 0.4 to 1.1 seconds, and the server ends. A slower loop sent messages for the whole 10 seconds: the main process held 209 MB and its main thread was blocked for at most 21 ms.
- **The list of names.** The kit works with a list of what stays, not of what goes, so a new API of a later Chromium goes away too. When a global does not go away, the kit stops and no program runs. A test compares the names that a program sees with the names of the language.
- **A check of what stays.** A program collected the 960 functions that it can reach from its globals, and called each one with 20 kinds of `this` and 10 lists of arguments, 201,600 calls in all. The main process got no console message and no request, and grew by 2 MB. One `import()` after that gave the one message that we expected, so the counter works.

### The artifact frame has the same problem

This part exists on `main` today and we did not change it. The review ran the `window.open` loop in an artifact: the main process was blocked for 5.4 seconds and held 7.0 GB. The loops over `document.title` and `window.moveTo` did no harm there. In our runs 21 loops in a sandboxed child frame harmed the app, among them console messages and `Blob`. We did not run those in an artifact, and we expect the same result.

The protection of the server runtime does not cover an artifact. The kit runs only in the Worker of a server, and the watchdog ends only the processes of servers. The watchdog could also watch the process of an artifact frame. That is separate work.

## The forms compared

First round. Each form ran the same two programs in the real app, with the app window minimized and without focus for 10 minutes. One run for each cell. "Ten timers" is a tool that waits 10 ms ten times, so 100 ms is the floor.

| | `iframe`, not displayed | `iframe` of 1 pixel | Frames in one shared hidden window | View without a window | One hidden window each |
|---|---|---|---|---|---|
| Ten timers before the wait | 9,446 ms | 117 ms | 124 ms | 870 ms | 118 ms |
| Ten timers after the wait | 9,969 ms | 120 ms | 121 ms | 910 ms | 113 ms |
| The same with throttling left on | 225,821 ms | 240,483 ms | not run | not run | 115 ms |
| CPU work after the wait | 167 ms | 168 ms | 165 ms | 283 ms | 168 ms |
| One server can send a message to another | Yes | Yes | Yes | No | No |
| Process runs on after the app ends a loop | 10.0 s | 10.0 s | 0.02 s | 0.02 s | 0.02 s |
| Server after a reload of the app page | Gone | Gone | Kept its memory | Kept its memory | Kept its memory |
| App quits with its window without a change | Yes | Yes | No | Yes | No |

Why the others lost:

- **`iframe` in the app window.** The best variant, 1 pixel with throttling off, passes the wait. It still loses. A reload of the app page ends each server. The app must turn throttling off for its own window. Each frame in the window can reach the others through `parent.frames`, so two servers, or a server and an artifact, can exchange data past the gateway. After the app removes a frame that loops, its process runs for 10 more seconds.
- **Frames in one shared hidden window.** It passes the wait and the reload. The frames can still reach each other. The app must end a loop with a signal to a process id.
- **View without a window** (`WebContentsView`). It needs neither the change to `broadcast` nor the change to the quit. macOS runs its process at background priority, also with throttling turned off. Ten timers took between 849 ms and 1,934 ms in our runs, so a tool with a few timers misses the limit of 1 second.

Second round, inside one hidden window for each server. The table of ways above has the numbers.

- **The program in the page.** The first form. 26 loops harm the app.
- **The program in a sandboxed child frame.** The title and the window moves do no harm there. 21 loops still harm the app, among them console messages, `Blob`, popups, form submits and reloads. The kit cannot remove all of these: a script cannot delete `document` and `location` from a frame, and a loop over `location.reload()` alone harms the app.
- **The program in a Worker.** 10 loops harm the app, and each of them needs a global or an event that the kit can take away. That is the chosen form.

The code of the forms that lost is on the branch `prototype/server-runtime-forms`, commit `494c6dca355b`. That branch does not merge. Its watchdog lacks one later fix: it can also end a server that starts within 10 seconds after the others ended.

## Evidence for each condition

The tests are in `apps/desktop/e2e` and start the built app. `servers.spec.ts` has the behavior, `server-floods.spec.ts` the loops, `server-protections.spec.ts` the walls, and `server-background.spec.ts` the background.

| Condition | Result | Evidence |
|---|---|---|
| 1. A call from the main process, with no artifact open | Met | "the main process calls a tool of a server that the user does not see, while no artifact is open": the tool `add` answers `{ count: 2 }`, then `{ count: 5 }`. |
| 2. A call within 1 second after 10 minutes in the background | Met | Real wait of 600,009 ms on the CI machine: the first call took 8.6 ms, and the slowest of 20 calls took 669 ms. See the next section. |
| 3. 14 ways to make a connection | Met | "a server reaches no network destination in the 14 ways of the artifact test": the program finds none of the 14 names. The same 14 ways in the page around the program reach nothing either. The HTTP listener got only `GET /control`, the UDP listener got only `control`, and the network log holds no name lookup. |
| 4. No token, no Node.js, Electron or app API | Met | "a server reads no token and gets no API of Node.js, Electron or the app page", with a connected server that issued tokens and a gateway endpoint in use. "a program gets the language, timers and nothing else of a Worker" compares the full list of names. "the app API refuses the page of a server and sends it nothing" gives the page the IPC of Electron on purpose, and the app still refuses. |
| 5. Endless loop | Met | "an endless loop fails the call within the time limit, the window stays usable, and the next call succeeds". 26 tests, each with a loop that harmed or could harm the app in another form. Three tests for the watchdog and one for the memory limit. The table of ways has all 96 loops. |
| 6. Two servers | Met | "a server cannot read the data of another server": a program finds no storage and no channel, and its memory is its own. "two servers share no process and no session". |
| 7. Reload of the app page | Met | "a server keeps its memory when the app page reloads": the counter goes on from 7 to 8. |

## Condition 2 in detail

Playwright cannot measure this condition. It starts an app with `--disable-background-timer-throttling` and `--disable-renderer-backgrounding`, so each form passes. The test starts the app without Playwright and drives it from a script in the main process (`e2e/harness/background-run.cjs`).

The run needs an unlocked screen. Under a locked screen the system does not slow an ordinary hidden page down, so the run proves nothing. The test measures the control for this reason. On CI the test fails when the control is not slow. On another machine it reports itself as skipped.

The run uses two servers. One is as the app starts it. The window of the other one was shown once and hidden again, because Chromium counts only such a page as hidden. The control is an ordinary hidden page, with ten timers in the page and in a Worker of it. 15 seconds is the end of the wait for the control.

| Machine | The setting | Control: page | Control: Worker | Server as the app starts it | Server whose window was shown once |
|---|---|---|---|---|---|
| CI | on | 15,006 ms | 170 ms | 614.8 ms | 669 ms |
| CI | off | 15,004 ms | 142 ms | 676.1 ms | 162.8 ms |
| Our Mac, screen unlocked | off | 15,002 ms | 1,902 ms | 138.3 ms | 1,919.9 ms |
| Our Mac, screen unlocked | on | 15,001 ms | 1,051 ms | 120.5 ms | 122.1 ms |

Each run waited 10 minutes. The two columns on the right show the slowest of 10 calls after the wait.

- **On CI the condition is met.** The control page was slow, and each call of both servers returned within 1 second. The CI machine is slower than ours, so its numbers are higher.
- **CI does not show all.** The Worker of the control page was not slow there. On our Mac it was. So a run on CI cannot show that the setting `backgroundThrottling: false` works.
- **The setting is necessary.** The CI numbers made us remove it for a time. On our Mac, ten timers then took up to 1,919.9 ms in the server whose window was shown once, and the test failed. The setting is back.
- **A server as the app starts it was fast on our Mac also without the setting.** The app never shows the window of a server, so the setting protects against a later change.
- **With the setting the condition is met on our Mac too.** The slowest of 20 calls after the wait took 122.1 ms.

The kept test waits 15 seconds. The control page is already slow after that time.

## Start time and memory

Measured on macOS 27.3, Apple M4 Pro, 24 GB, Electron 45.6.0, built app, load average 1.5 to 2.3 on 12 cores, display off. Five runs of the app, 10 servers in each run, no failed start and no wrong answer.

| Median (range) | A server | A hidden window with an empty page |
|---|---|---|
| Start, until the program can answer | 74 (62 to 81) ms | 73 (69 to 80) ms |
| One call of a tool that returns its argument | 0.2 (0.2 to 0.5) ms | |
| Memory of its process | 19.1 (19.0 to 19.2) MB | 16.2 (16.1 to 16.3) MB |
| Memory of the whole app for each further server | 21.6 (21.4 to 21.7) MB | |
| Memory of the whole app for the first server, with the thread of the watchdog | 27.9 (27.8 to 32.3) MB | |

The window is what costs. An empty hidden window takes about the same time, so a faster kit or Worker would not make the start faster. The first form took a median of 71 ms and 16.3 MB for its process.

Memory is the footprint that Activity Monitor shows, read with `/usr/bin/footprint`. The program in this measurement holds no data. A real server adds its own data.

## What the next work must know

`server-service.md` closes five of these points: the storage path, the limit of the queue, the limit for the size of a program (1 MB, in `server_create`), stop and replace, and the answer that is large as data. The tools of other connectors, the time limit for a slow connector and the other points are still open. The list below is the text of 2026-12-25.

- **A server cannot start a request yet.** Storage and the tools of other connectors need a path from the Worker through the page to the main process. The path is a new way to flood the main process. The page must limit the number and the size of the requests, as it does for the answers.
- **A call has one time limit for everything.** A tool that waits for a slow connector needs another rule. A program that needs more than 10 seconds for its start and its tool together never answers after its server ended.
- **One slow call holds the others.** The queue has no limit yet.
- **The size of a program has no limit.** In the second review a program of 100 MB failed its start at the memory limit, and the main process held 772 MB for a moment.
- **The runtime has no stop and no replace.** A server that started keeps its id until the app quits. An update of a program needs both.
- **`eval`, `new Function`, `import()` and WebAssembly do not work.** A program that contains a library with one of them fails. `Function`, `crypto` and `performance` do not exist as names. The list in `server-worker.js` can grow by a name that sends nothing to the main process. Run the loops again for each new name.
- **A loop that starts after the answer is not noticed at once.** It uses one CPU core until the next call, which fails after 10 seconds, or until the memory limit.
- **An answer that is small as text and large as data ends all servers.** The main process parses each answer, and the watchdog counts that memory as growth. A tool that returns 1.6 million empty arrays stays below 5,000,000 characters. In the second review one server failed on its fifth such call in a row, and a second server that did nothing lost its memory. Four servers with one such call each had the same effect on a fifth. Ordinary records of 4.6 million characters did not do this. So one server can empty the memory of the others with answers that the runtime allows. The next work must lower the limit of an answer, or limit the volume of answers in a time window, or not parse the answer in the main process, and add a test.
- **The watchdog ends all servers**, because it cannot tell which one floods the main process. It also ends them when the main thread is blocked for 5 seconds for another reason, for example by a system dialog. The next call starts each server again with empty memory.

## Limits of the evidence

- We wrote each program in these tests. No real model wrote a server.
- The 96 loops are the ways that we thought of. The allowlist of names and the watchdog cover the rest, and we cannot prove that no other way exists.
- One machine and one macOS version, plus the macOS machine of CI for the tests and for condition 2. Not tested: sleep and wake of the machine, a signed and packaged app, more than 11 servers.
- Each loop ran once in each form. We ran 16 of the page loops again, because another loop ran at the same time, and the files hold the second run.
- Each form in the first round ran once for each setting. That table comes from `results/compare-forms.jsonl`, which an earlier version of `compare-forms.cjs` recorded with the same steps and the same tools. For the `iframe` of 1 pixel, the row about the quit comes from the repeat (`results/compare-forms-locked-screen.jsonl`). In the repeat the screen locked while the eight apps started, and the values after the wait agree except two: with throttling on, the `iframe` of 1 pixel took 139 ms and not 240,483 ms, and the view without a window took 1,934 ms and not 910 ms.

## How to repeat

Build once from the repo root with `pnpm build`, then go to `apps/desktop`. Each script opens windows.

```
# Condition 2 with the real wait (also builds the app). Keep the screen unlocked.
BACKGROUND_WAIT_MS=600000 pnpm test:e2e e2e/server-background.spec.ts

# The loops and the watchdog
pnpm test:e2e e2e/server-floods.spec.ts

# Start time and memory
ULTRA_USER_DATA_DIR=$(mktemp -d) node_modules/.bin/electron \
	-r ../../devdoc/decisions/server-runtime/measure.cjs . -ApplePersistenceIgnoreState YES

# The 96 loops, from a checkout of the branch prototype/server-runtime-forms. Its README has the other forms.
cd devdoc/decisions/server-runtime/floods && APP_DIR=<apps/desktop of this checkout> node run.mjs app
```

The raw results are in `devdoc/decisions/server-runtime/results/`:

| File | What it holds |
|---|---|
| `floods-page.jsonl`, `floods-frame.jsonl`, `floods-worker.jsonl` | The loops in the page, in the child frame and in a Worker that keeps its globals |
| `floods-first-form-watchdog.jsonl` | The loops of the review in the first form with only the watchdog |
| `floods-chosen-form.jsonl` | The 96 loops in the chosen form |
| `background-10-minutes-ci.json` | Condition 2 for the chosen form, on CI |
| `background-10-minutes-ci-without-setting.json`, `background-10-minutes-mac-without-setting.json` | The same without `backgroundThrottling: false`, on CI and on our Mac |
| `background-10-minutes-mac.json` | Condition 2 for the chosen form, on our Mac |
| `reach.json` | The calls of each function that a program can reach in the chosen form |
| `measure.jsonl` | Start time and memory of the chosen form |
| `compare-forms.jsonl`, `compare-forms-locked-screen.jsonl` | The first round of the comparison |
| `first-form-*.json*` | Start time, memory and background runs of the first form |

The numbers of the review are in its comment on pull request 22.
