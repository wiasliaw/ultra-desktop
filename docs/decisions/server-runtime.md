# The runtime of a local server

Date: 2026-12-24. Status: answered by a prototype in the real app. This document closes the open point of decision 1 in `docs/decisions/local-server.md`.

## Conclusion

**A hidden sandboxed frame is feasible.** The chosen form is one hidden window for each server.

The prototype met each condition in the real app. Nothing in the app starts a server yet, and the user sees no change.

## The chosen form

Each server has one page. The page runs in a window that the app never shows (`show: false`), in a process of its own in the Chromium sandbox, with a session of its own that exists only in memory.

- **Program.** The main process opens an empty page and runs the program in it. The content policy of the page allows no source at all, so the program cannot load or evaluate more code.
- **Tools.** The program adds each tool with one function: `ultra.addTool('add', ({ a, b }) => a + b)`. A tool can be asynchronous. Its result must be JSON.
- **Call path.** The main process runs a script in the page with `webContents.executeJavaScript` and waits for the answer. The page has no preload script and no channel to the app, so no Electron API exists in it.
- **Time limit.** A start and a call each have 10 seconds. At the limit the app ends the window and its process. Each call that waits on that server fails. The next call starts the program again with empty memory.

The code is `apps/desktop/src/main/server-runtime.ts`, `server-kit.js` and `server-document.ts`. The network wall is the one of milestone 1: `lockDownSession` and `lockDownWebContents` in `network-lockdown.ts`.

The main process exports the runtime from its entry file, and the tests call it there. No page, IPC channel, environment variable or menu reaches it.

### What the form changed in the app

The app assumed that each window shows the app. A hidden window breaks that in three places:

1. `registerIpc` accepted a call from the top frame of any window. The page of a server is a top frame. The check now also asks for the session of the app window.
2. `broadcast` sent chat events and the connector list to each window. It now sends them to the app window only.
3. Electron quits when the last window closes, and a hidden window counts. The app now quits when the app window closes.

## The forms compared

Each form ran the same two programs in the real app, with the app window minimized and without focus for 10 minutes. One run for each cell. "Ten timers" is a tool that waits 10 ms ten times, so 100 ms is the floor.

| | `iframe`, not displayed | `iframe` of 1 pixel | Frames in one shared hidden window | View without a window | One hidden window each (chosen) |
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
- **View without a window** (`WebContentsView`). It needs neither the change to `broadcast` nor the change to the quit. macOS runs its process at background priority, also with throttling turned off. Ten timers took between 848 ms and 2,021 ms in our runs, so a tool with a few timers misses the limit of 1 second.

## Evidence for each condition

The tests are in `apps/desktop/e2e`. `servers.spec.ts`, `server-protections.spec.ts` and `server-background.spec.ts` start the built app.

| Condition | Result | Evidence |
|---|---|---|
| 1. A call from the main process, with no artifact open | Met | "the main process calls a tool of a server that the user does not see, while no artifact is open": the tool `add` answers `{ count: 2 }`, then `{ count: 5 }`. |
| 2. A call within 1 second after 10 minutes in the background | Met | Real wait of 600,002 ms: the first call took 0.4 ms, and the slowest of 20 calls took 137.4 ms. See the next section. |
| 3. 14 ways to make a connection | Met | "a server reaches no network destination in the 14 ways of the artifact test": the HTTP listener got only `GET /control`, the UDP listener got only `control`. The probe is the same code as in the artifact test. The network log holds no name lookup of the program. |
| 4. No token, no Node.js, Electron or app API | Met | "a server reads no token and gets no API of Node.js, Electron or the app page", with a connected server that issued tokens and a gateway endpoint in use. "the app API refuses the page of a server and sends it nothing" gives the page the IPC of Electron on purpose, and the app still refuses. |
| 5. Endless loop | Met | "an endless loop fails the call within the time limit, the window stays usable, and the next call succeeds": the call fails after 10 seconds. During the loop, the window took text and clicks, and another server answered. |
| 6. Two servers | Met | "a server cannot read the data of another server": one server writes to cookies, five kinds of storage, a lock and two message channels, and the other one finds nothing. "two servers share no process and no session". |
| 7. Reload of the app page | Met | "a server keeps its memory when the app page reloads": the counter goes on from 7 to 8. One manual run with the development server gave the same result. |

## Condition 2 in detail

Playwright cannot measure this condition. It starts an app with `--disable-background-timer-throttling` and `--disable-renderer-backgrounding`, so each form passes. The test starts the app without Playwright and drives it from a script in the main process (`e2e/harness/background-run.cjs`).

The run uses two servers. One is as the app starts it. The window of the other one was shown once and hidden again, because Chromium counts only such a page as hidden.

| 5 calls each | Before | After 600,002 ms |
|---|---|---|
| Echo, plain server | 0.3 to 0.7 ms | 0.2 to 0.4 ms |
| Ten timers, plain server | 112.3 to 122.1 ms | 120.8 to 133.6 ms |
| Echo, server hidden again | 0.2 to 0.6 ms | 0.2 to 0.3 ms |
| Ten timers, server hidden again | 111.5 to 120.2 ms | 126.6 to 137.4 ms |

**What the kept test proves.** It waits 15 seconds. It proves that a server escapes the throttling that Chromium applies to a hidden page from the first seconds. With `backgroundThrottling: false` removed, ten timers took 9,379 ms and the test failed. The test also runs a control page with throttling on. When the system does not throttle the control, the test reports itself as skipped, because it then proves nothing. This happens when the screen is locked. On the macOS machine of CI the control was throttled and the test passed.

**What only the 10 minute runs prove.** Chromium throttles harder after minutes: ten timers took more than 3 minutes in an `iframe` with throttling on. Only a real wait shows that a server escapes that stage too.

**The state of the screen.** The display was on and the screen was unlocked for the full run. In an earlier run of the same code the display turned off after about 6 minutes, and the screen locked later. Its slowest call after the wait took 122.8 ms (`results/background-10-minutes-locked-screen.json`).

## Start time and memory

Measured on macOS 27.3, Apple M4 Pro, 24 GB, Electron 45.6.0, built app, load average 2.4 to 2.9 on 12 cores, with a second, idle copy of the app open. Five runs of the app, 10 servers in each run, no failed start and no wrong answer.

| For one server | Median | Range | Limited by |
|---|---|---|---|
| Start, until its tools can answer | 71 ms | 63 to 78 ms | The launch of the Chromium process |
| One call of an echo tool | 0.2 ms | 0.1 to 0.3 ms | Not studied. It is 5,000 times below the limit of 1 second. |
| Memory of its process | 16.3 MB | 16.2 to 16.4 MB | An empty Chromium page |
| Memory of the whole app, added | 19.8 MB | 19.8 to 19.9 MB | The process above, plus 3.3 MB in the main process |

The limit is Chromium, not our code. A hidden window with `about:blank` took 74 ms and 16.2 MB in the same runs, in alternation with the servers. In a separate run with event times, the window took 12 ms, the process launch about 53 ms, and the kit and the program 2 ms.

Memory is the footprint that Activity Monitor shows, read with `/usr/bin/footprint`. The program in this measurement holds no data. A real server adds its own data.

## What the next work must know

- **A server cannot start a request yet.** Storage and the tools of other connectors need a path from the page to the main process. Two ways worked in a scratch script outside the app. In the first one, the main process waits on a promise that the page settles with its next request. In the second one, a preload script gives the page one `MessagePort`. The first one keeps the page free of Electron code, so we recommend it.
- **The limit of 10 seconds covers the whole call.** It is one constant. A tool that waits for a slow connector needs another rule.
- **`eval`, `new Function` and WebAssembly do not run.** A program that contains a library with one of them fails.
- **A loop that starts after the answer is not noticed at once.** It uses one CPU core until the next call, which fails after 10 seconds.
- **No limit exists for memory or for the size of an answer.** In one manual run, a program that filled memory lost its process after 0.4 seconds, and the next call succeeded. An answer of 50 MB went through.
- **A server that loops and also handles `beforeunload` delays the quit of the app by 1 second.** Each other server that we tried let the app quit at once.

## Limits of the evidence

- We wrote each program in these tests. No real model wrote a server.
- One machine and one macOS version. Not tested: sleep and wake of the machine, a signed and packaged app, more than 10 servers.
- Each form in the comparison ran once for each setting.
- The table of the forms comes from `results/compare-forms.jsonl`, which an earlier version of `compare-forms.cjs` recorded with the same steps and the same tools. For the `iframe` of 1 pixel, the row about the quit comes from the repeat below.
- We repeated the comparison with the committed script (`results/compare-forms-locked-screen.jsonl`). The screen locked while its eight apps started. All rows gave the same answer except one: with throttling on, the `iframe` of 1 pixel took 139 ms and not 240,483 ms. We infer that a window which the app minimizes under a locked screen does not count as hidden.

## How to repeat

Keep the screen unlocked. Build once from the repo root with `pnpm build`, then go to `apps/desktop`. Each script opens windows and prints one line of JSON.

```
# Condition 2 with the real wait (also builds the app)
BACKGROUND_WAIT_MS=600000 pnpm test:e2e e2e/server-background.spec.ts

# Start time and memory
ULTRA_USER_DATA_DIR=$(mktemp -d) node_modules/.bin/electron \
	-r ../../docs/decisions/server-runtime/measure.cjs . -ApplePersistenceIgnoreState YES

# One form of the comparison
FORM=view THROTTLE=off WAIT_MS=600000 ULTRA_USER_DATA_DIR=$(mktemp -d) node_modules/.bin/electron \
	-r ../../docs/decisions/server-runtime/compare-forms.cjs . -ApplePersistenceIgnoreState YES
```

`FORM` is `iframe`, `iframe-1px`, `shared-window`, `view` or `window`. `THROTTLE` is `on` or `off`. The raw results are in `docs/decisions/server-runtime/results/`.
