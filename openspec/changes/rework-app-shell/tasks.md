# Tasks

Run each command from the repo root. "e2e `<file>`" means `pnpm --filter ultra-desktop test:e2e e2e/<file>`. Each e2e test uses the fake agent and fake MCP servers. No task sends a prompt to a real model.

## 1. Baseline and prototypes

- [ ] 1.1 Count the protection tests on `main` before any other change: the tests that `AGENTS.md` asks for on credentials, the artifact sandbox and permission checks. Write the list and the count into the row G1 of `GOALS.md`; verify: `pnpm test` and `pnpm test:e2e` end with 0 failures, and the "目前基準" cell of G1 holds a number in place of "Not measured"
- [ ] 1.2 Prototype P1 in `spikes/session-config-options/`: start the real adapter with a temporary HOME, send ACP `session/new` and no prompt, print the config options, set a model and an effort, and print the values that the adapter reports back. Write the result into a README in that folder; verify: `node spikes/session-config-options/run.mjs` prints the model list, the effort list and the two new values, or prints which of them is missing. When one is missing, stop the work on group 7 and report to the owner
- [x] 1.3 Prototype P5: a script in the e2e harness that opens 1, 5 and 10 artifact frames in the app window and prints the memory of the renderer process for each count. Write the three numbers into the "Risks / Trade-offs" section of `design.md`; verify: the script prints three lines with a count and a number in MB, and `design.md` holds the same three numbers. The owner judges them before task 6.3
- [x] 1.4 Extend the fake agent in `packages/agent-runner/src/testing`: it answers `session/new` with model and effort options from its script, records the config values that the client sets, accepts `session/resume` with a new server list, and sends a usage report at the end of a turn; verify: `pnpm --filter @ultra-desktop/agent-runner test` passes with one new test for each of the four behaviors

## 2. Window frame

- [ ] 2.1 Add the shadcn/ui components `dropdown-menu`, `select`, `tabs`, `resizable` and `alert-dialog` to `apps/desktop/src/renderer/src/components/ui`; verify: `pnpm typecheck` ends with 0 errors and `pnpm build` ends with exit code 0
- [ ] 2.2 Build the three columns with the four views of the middle column and the new left column (nav items, a place for the session list, "Settings" at the bottom). Move the collapse of the left column to the new frame; verify: e2e `shell.spec.ts` passes with tests for "Three columns", "Views of the middle column" and "Collapse of the left column"
- [ ] 2.3 Add the drag of both column borders with the limits 200 to 400 px, 320 px and 340 px, the order in which columns shrink in a narrow window, and the stored widths; verify: e2e `shell.spec.ts` passes with tests for "Column width by drag", "Columns fit a small window" and "Layout state between starts"
- [ ] 2.4 Change the UI text to "session": "New session", "Allow for this session", "Restart session", and the labels that assistive technology reads; verify: `grep -rniE "new chat|this chat|restart conversation" apps/desktop/src/renderer` prints nothing, and e2e `shell.spec.ts` passes with the test for "One word for a conversation"

## 3. Session store and session service

- [ ] 3.1 Add the session store in the main process: `sessions/<id>/session.json` and `messages.json`, the UUID check and `directChild` on each path, create, read, list, update and delete, and the day counter in `sessions/counter.json`; verify: `pnpm --filter ultra-desktop test` passes with unit tests for each operation, for an id that is no UUID, for a write that fails before the rename, and for a number that does not return after a delete
- [ ] 3.2 Replace the single conversation of `chat-service.ts` with a map of running sessions. Each session has its own agent process and its own endpoint token. Each chat event carries the session id. The service writes each message to the store; verify: `pnpm --filter ultra-desktop test` passes with tests for two sessions that run at the same time and for messages that are on disk after each event
- [ ] 3.3 Add the IPC channels and the preload API for sessions: list, open, create at the first message, send, stop, rename, pin, archive, unarchive, delete, search. Each handler checks the sender, as the existing handlers do; verify: `pnpm --filter ultra-desktop test` passes with one test for each channel in `ipc.test.ts`, and one that fails when the sender check is removed
- [ ] 3.4 Add `resume` to `packages/agent-runner`: ACP `session/resume` with a server list; verify: `pnpm --filter @ultra-desktop/agent-runner test` passes with a test that resumes a session of the fake agent with a longer server list
- [ ] 3.5 End the agent process of a session that is idle and leaves the screen. Resume it with the connectors of that moment when the user opens it or sends a message. Show the resume failure as an error in the session; verify: `pnpm --filter ultra-desktop test` passes with tests for the end of the process, for the server list of the resume, and for the failure

## 4. Session list and session view

- [ ] 4.1 Build the session list: rows, the groups "Pinned", "Today", "Yesterday" and "Earlier", the four marks, and the first title; verify: e2e `sessions.spec.ts` passes with tests for "New session", "First title of a session", "Groups of the session list" and the four scenarios of "Marks of a session row"
- [ ] 4.2 Open a session from the list: messages from the store, then the resume. Keep a running session running when another view opens; verify: e2e `sessions.spec.ts` passes with tests for "Messages survive a restart", "Return to a session", "Sessions run at the same time" and "No agent process for an idle session"
- [ ] 4.3 Add the row menu with rename and pin; verify: e2e `sessions.spec.ts` passes with tests for "Rename a session" and "Pin a session"
- [ ] 4.4 Add archive, the "Active" and "Archived" filter, the read-only view of an archived session, and unarchive; verify: e2e `sessions.spec.ts` passes with tests for "Archive a session"
- [ ] 4.5 Add delete with its confirmation dialog, the disabled items while a session runs, and the deny-then-stop step while an approval waits; verify: e2e `sessions.spec.ts` passes with tests for "Delete a session", "No archive or delete while running" and both scenarios of "Archive or delete while an approval waits"; the fake MCP server records 0 calls in both
- [ ] 4.6 Add the search in titles and messages; verify: e2e `sessions.spec.ts` passes with the three scenarios of "Search in the session list"
- [ ] 4.7 Measure the search and the return to a session with 200 stored sessions of 200 messages each. Write the numbers into the "Risks / Trade-offs" section of `design.md`; verify: e2e `session-speed.spec.ts` passes: the last message is on the screen in 200 ms or less and the message box accepts a message in 2 s or less, and the test prints the time of one search
- [ ] 4.8 Replace the "start a new chat" banner with "Reload connectors"; verify: e2e `sessions.spec.ts` passes with both scenarios of "Connectors of a resumed session" and both scenarios of "Reload connectors in a session"

## 5. Session approvals on disk

- [ ] 5.1 Keep the approvals of a session in `sessions/<id>/approvals.json`: the main process writes an entry of server URL and tool name in the handler of the user's click, and reads the file when the session starts or resumes; verify: `pnpm --filter ultra-desktop test` passes with tests for write, read, a damaged file (no approval counts), and a delete with the session
- [ ] 5.2 Add the e2e tests of the capability; verify: e2e `session-approval.spec.ts` passes with a test for each scenario of "Approval for the whole session", "Approval survives a return and a restart", "Approval bound to the server and the tool", "Approval bound to one session", "Delete removes the approval" and "The agent cannot write an approval"
- [ ] 5.3 Break each check once and see its test fail: the URL in the key, the tool name in the key, the session in the key, the sender check of the approval channel, the delete with the session. Do not break a path or id check in a run that writes or deletes; argue those from the code; verify: the PR description lists each of the five breaks with the name of the test that failed, and the "目前基準" cell of S1 in `GOALS.md` holds the count

## 6. Right column and artifacts

- [ ] 6.1 Build one artifact component that holds the frame, the approval screen, the error strip and the reload, and use it in the existing panel; verify: e2e `artifacts.spec.ts` and `artifact-protections.spec.ts` pass with no test removed
- [ ] 6.2 Remove the automatic open. An artifact card opens a tab. An update reloads a tab that is open and changes no active tab; verify: e2e `artifact-tabs.spec.ts` passes with the three scenarios of "Only a click opens an artifact" and both scenarios of "Open from a card"
- [ ] 6.3 Build the tab bar and the tabs of a session, in memory, with the frames of the session on the screen kept alive; verify: e2e `artifact-tabs.spec.ts` passes with tests for "Tabs of the right column", "Tabs belong to the session", "Content of a tab while its session is on the screen" and "No tabs after a restart"
- [ ] 6.4 Add the button of the right column, the open state of each session, the empty state, and the close with the last tab; verify: e2e `artifact-tabs.spec.ts` passes with both scenarios of "Button of the right column" and both scenarios of "Open state of the right column"
- [ ] 6.5 Build the Artifacts page: the list with title, update time, delete and damaged entries, and the artifact inside the page with the return control; verify: e2e `artifacts-page.spec.ts` passes with tests for "List of the Artifacts page", "Artifact inside the Artifacts page" and both scenarios of "Artifact approval in both places"
- [ ] 6.6 Run the artifact protections against both places: the network probes, the undeclared call, the call before an approval, the forged frame message; verify: e2e `artifact-protections.spec.ts` passes with each probe run once in a tab and once on the Artifacts page

## 7. Model, effort and usage

- [ ] 7.1 Add the session config options to `packages/agent-runner`: read the options from `session/new`, set a value before the first prompt, and pass the usage report of a turn to the caller; verify: `pnpm --filter @ultra-desktop/agent-runner test` passes with tests for the three behaviors
- [ ] 7.2 Start the agent session of an empty session when its view opens, and end it when the user leaves the empty session; verify: `pnpm --filter ultra-desktop test` passes with tests for the start, for the end, and for a first message that uses the same agent session
- [ ] 7.3 Build the two menus of the message box, their first values, their lock, and the stored model and effort of a session; verify: e2e `model-selection.spec.ts` passes with tests for "Model and effort menus", "First values from the defaults", "The session uses the chosen values", "Menus lock after the first message" and "The message box does not change the defaults"; the log of the fake agent holds the chosen model and effort
- [ ] 7.4 Show the context usage and store the last numbers with the session; verify: e2e `model-selection.spec.ts` passes with the three scenarios of "Context usage"

## 8. Connectors page

- [ ] 8.1 Build the Connectors page with the list, the detail area and the empty state, and move add, cancel, reconnect and remove there. Remove the connector section of the old sidebar; verify: e2e `connectors.spec.ts` passes with tests for each requirement of the capability, and the earlier connector tests pass against the page
- [ ] 8.2 Change the text of the empty session to name the Connectors page; verify: e2e `connectors.spec.ts` passes with the test for "The empty session names the page"

## 9. Settings page

- [ ] 9.1 Add the settings store in the main process (`settings.json`) with its IPC channels: appearance, default model, default effort; verify: `pnpm --filter ultra-desktop test` passes with tests for read, write, a damaged file (the defaults count), and the sender check
- [ ] 9.2 Build the Settings page with the Appearance part. Set `nativeTheme.themeSource` from the setting; verify: e2e `settings.spec.ts` passes with tests for "Settings page" and both scenarios of "Appearance"
- [ ] 9.3 Build the Provider part and the Defaults part; verify: e2e `settings.spec.ts` passes with both scenarios of "Provider state" and the test for "Defaults for a new session"
- [ ] 9.4 Build the Data part: the path and "Reveal in Finder"; verify: e2e `settings.spec.ts` passes with a test in which the test harness records the path that the app gives to the system
- [ ] 9.5 Build "Delete all data": the confirmation dialog, the stop of sessions and local servers, the delete by name through `directChild`, the cleared window storage, and the restart; verify: `pnpm --filter ultra-desktop test` passes with a pure test for the list of paths and for a name that leaves the data folder, and e2e `settings.spec.ts` passes with both scenarios of "Delete all data" inside a data folder that the test made

## 10. Integration

- [ ] 10.1 Run the whole suite on the branch; verify: `pnpm typecheck` ends with 0 errors, and `pnpm test` and `pnpm test:e2e` end with 0 failures
- [ ] 10.2 Count the protection tests again and compare with task 1.1; verify: the count is the count of 1.1 or higher, and each test of the 1.1 list still exists
- [ ] 10.3 Check that each Scenario of the seven spec files has an e2e test; verify: a table in the PR description maps each Scenario name to a test name, with no empty cell
- [ ] 10.4 Make the screenshots again: each new screen at 1280x800 and 940x560, light and dark; verify: `pnpm --filter ultra-desktop screenshots` ends with exit code 0, and `devdoc/screenshots/` holds four files for each screen of this list: session, empty session, archived session, session list with menu, right column with tabs, empty right column, Artifacts page, artifact inside the page, Connectors page, Settings page
- [ ] 10.5 Update the developer documents that describe the old behavior: the sentence in `devdoc/decisions/connector-in-session.md` about a new chat for changed connectors, and the README if it names the sidebar lists. Add `devdoc/decisions/sessions.md` with the decisions of `design.md` that a later change must know; verify: `grep -rniE "new chat|start a new chat" devdoc README.md` prints nothing

## Workflow follow-up

- The owner runs the usage check with a real model (P3): send one message, and compare the percentage in the message box with the usage that Claude Code reports.
- The owner judges the memory numbers of task 1.3 before task 6.3 is merged.
- The work on the local server screens is rewritten for the Connectors page after this change is delivered.
- Archive this change after it is delivered and meets the review rules of `AGENTS.md`.
