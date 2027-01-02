# Design

## Context

- The renderer has three parts today: a sidebar of 272 px with the artifact list and the connector list, the chat, and one artifact panel (`apps/desktop/src/renderer/src/components`). `components/ui` holds three components: `button`, `input`, `tooltip`.
- The main process holds one conversation at a time (`conversation` in `apps/desktop/src/main/chat-service.ts`). A new chat ends the agent process of the old one. The messages and the "allow for this chat" set are in memory only.
- A chat talks only to the connectors that existed at its start. When they change, the chat asks for a new chat.
- The app opens an artifact when the agent creates it (`created` event in `hooks/use-artifacts.ts`).
- The appearance follows macOS only (`prefers-color-scheme` in `src/shared/theme.css`). The app has no settings file.
- ACP `session/resume` with another list of MCP servers works without a prompt and takes about 365 ms. `devdoc/decisions/connector-in-session.md` holds the measurement. A resume cancels an answer that is running.
- The ACP adapter 0.118.0 has session config options with the ids `effort`, `agent` and `ultracode`, and code for a model option. `packages/agent-runner` uses none of them today.
- The network block covers the whole app process (`src/main/network-lockdown.ts`). This change does not touch it.
- `directChild` in `src/main/files.ts` is the second, independent check for each path that holds an id. The artifact store uses it with a UUID check.
- `AGENTS.md`: no release exists, so no migration code. A change to a permission check must keep or add a test that fails when the protection breaks. Agents do not send a prompt to a real model.
- `mockup.html` in this folder shows each screen. The owner accepted it on 2027-01-02.

## Goals / Non-Goals

**Goals:**

- The three-column window of the mockup, with the four views of the middle column.
- Many sessions that the user can leave, return to and continue, also after a restart.
- A model and an effort for each session, and the display of the context usage.
- An artifact in a tab of a session or inside the Artifacts page, opened only by a click.
- No protection of the artifact sandbox, the local server or the gateway gets weaker.

**Non-Goals:**

- A browser in the right column, and any change to the network block.
- A change of model or effort in the middle of a session, and a choice of the context window size.
- A second provider.
- The screens of the local server. The Connectors page leaves room for them.
- System notifications, tabs that return after a restart, a limit on running sessions.
- A delete of the session files that Claude Code keeps, and a delete of single kinds of data.
- A carry-over of the one chat that the app has today.

## Decisions

Decisions of the owner, from the planning conversation and the mockup review of 2027-01-02. "No reason recorded" marks a choice that the owner made without a stated reason.

- **Left column: "New session", "Artifacts", "Connectors", the session list, and "Settings" at the bottom.** No reason recorded. Other options: keep the artifact and connector lists inside the column; lists that collapse; nav items for "Automations", "Library" and "Workspaces" as in the reference layout.
- **"Artifacts", "Connectors" and "Settings" are pages in the middle column.** No reason recorded. Other options for Settings: a window of its own; a dialog.
- **Both side columns collapse and resize by drag.** No reason recorded. Other options: collapse only; neither.
- **Sessions can be continued.** No reason recorded. Other option: read-only history.
- **Several sessions run at the same time, with no limit.** No reason recorded. Other options: one running session; a fixed limit; a limit after a memory measurement.
- **A session that needs attention shows a mark on its row, and nothing else.** No reason recorded. Other options: a macOS notification; a toast in the app.
- **Row actions: rename, pin, archive, delete. Date groups. Search in titles and messages.** No reason recorded. Other option for search: titles only.
- **Archive and delete are two actions. Archived sessions are behind a filter above the list.** No reason recorded. Other options: archive only; delete only from the archived view; a nav item or a Settings part for the archive.
- **Delete removes the records of the app and the approvals of the session. It leaves the session file of Claude Code.** The owner first kept the approvals and then agreed to delete them: a permission record without a session must not stay on disk.
- **Archive and delete are disabled only while the session runs.** Reason: a session that waits for an approval is paused, and no write is in progress. Before an archive or a delete, the app answers the waiting call with "deny" and stops the agent.
- **First title: the date and a number that starts at 1 each day.** No reason recorded. Other options: the first 60 characters of the first message; a title from the adapter.
- **A resumed session gets the connectors of that moment.** No reason recorded. Other option: the connectors of its start. This ends the earlier decision that a chat talks only to the servers it started with.
- **"Allow for this session" stays valid for the life of the session, on disk.** Reason of the owner: the approval is given to a session, so it counts inside that session at any time. Other options: ask again after each return; keep it only until the app quits.
- **Model and effort menus in the message box. They lock after the first message.** No reason recorded. Other options: menus that stay enabled and count for the next session; a question that offers a new session.
- **The context window is shown, not chosen.** No reason recorded.
- **A choice in the message box does not change the defaults of the Settings page.** Reason: one source for the defaults.
- **One tab for each open artifact, with no limit. The tabs belong to the session and do not return after a restart.** No reason recorded. Other options: one tab for each kind of content; tabs for the whole app; tabs that return.
- **Only a click of the user opens an artifact.** No reason recorded. Other options: open and switch always; open and switch only for the session on the screen; open without a switch.
- **The button of the right column is always in the session view. The open state belongs to the session. The column closes with its last tab.** The owner asked for the button after the mockup review. Other option that lost: no column and no button without a tab.
- **An artifact of the Artifacts page shows inside the page.** The owner chose this after the mockup review. It replaces the first choice, which returned to the last session and opened a tab there.
- **Settings parts: appearance, provider, defaults, data. "Delete all data" removes everything and starts the app again.** No reason recorded. A delete of single kinds of data is deferred.
- **The provider part holds Claude Code only.** Later a provider can be an agent CLI or a model API endpoint with a key. The endpoint form would end two earlier decisions: "keep ACP" and "the app handles no LLM credential". The owner knows this. Nothing of it is built now.
- **New UI components come from shadcn/ui:** `dropdown-menu`, `select`, `tabs`, `resizable`, `alert-dialog`.
- **One word for a conversation in the UI: session.**
- **This change comes before the work on the local server screens.** That work is rewritten for the Connectors page after this change.

Decisions that the agent proposes. The owner approves them with this document and can overturn each one.

- **One folder for each session: `sessions/<id>/` in the data folder, with `session.json`, `messages.json` and `approvals.json`.** The id is a UUID that the app makes. Each path goes through the UUID check and `directChild`. A delete removes the folder, so the messages and the approvals go in one action. Reason: the same pattern as the artifact store, and no approval can outlive its session. Other option: one file for all sessions, which makes each write rewrite every session.
- **`session.json` holds:** the ACP session id, the title, the date and the day number, the pin, the archive mark, the model, the effort, the time of the last activity, the not-read mark, the last state (idle or failed), and the last usage numbers.
- **The day counter is a file of its own (`sessions/counter.json`: date and last number).** Reason: a number must not return after a delete, so it cannot come from the sessions that exist.
- **A session gets its folder, its title and its row at the first message.** Reason: "New session" pressed several times must not leave empty rows or use numbers.
- **The main process keeps a map from session id to a running session.** It replaces the single `conversation`. Each entry has its own agent process, its own bearer token at the gateway endpoint, and its own approval set that is read from and written to `approvals.json`. Each chat event carries the session id.
- **The renderer holds the list summaries of all sessions and the full state of the session on the screen.** It asks the main process for the messages when the user opens a session. Reason: the 200 ms goal needs one read of one file, and the list needs no messages.
- **An idle session that leaves the screen loses its agent process. A return uses ACP `session/resume` with the connectors of that moment.** Reason: no limit on sessions exists, so memory must be bounded by what runs or shows. Cost: about 0.5 s until the message box accepts a message. The messages come from `messages.json`, so they show before the resume ends.
- **"Reload connectors" is the same `session/resume` for the session on the screen.** It is disabled during a turn because a resume cancels a running answer.
- **When a resume fails, the session shows an error and stays readable.** The user starts a new session. The app does not start a fresh agent inside the old session, because the agent would have no memory of the messages on the screen.
- **An approval entry is the pair of server URL and tool name.** This is the binding that the chat approval has today. Only the main process writes `approvals.json`, and only in the handler of the user's click. The tools that the agent can call write under `artifacts/` and `servers/` and get no path into `sessions/`.
- **Search runs in the main process over `session.json` and `messages.json` of each session, as a substring match without case.** No index. Reason: the simplest form that meets the spec. The risk is in the next section.
- **The agent session of a new, empty session starts when that view opens, with `session/new` and no prompt.** The model and effort options come from its answer, and the first message starts sooner. The chosen values are set as session config options before the first prompt. When the user leaves the empty session, its process ends. This depends on prototype P1. Other option: keep the option list from the last session, which shows nothing on the first start.
- **The usage numbers come from the report that the adapter sends at the end of a turn.** The app stores the last numbers in `session.json`. The fake agent sends the same event. The real report is checked by the owner (P3).
- **The tabs and the open state of the right column are renderer state in memory, keyed by the session id.** The frames of the session on the screen stay mounted and hidden when another tab is active. They are removed when the user opens another session. This depends on measurement P5.
- **One component shows an artifact in both places.** It holds the frame, the approval screen, the error strip and the reload. The tab and the Artifacts page each render it. The main process already decides each call by the artifact id, so two frames of one artifact are two equal callers.
- **The appearance is `nativeTheme.themeSource`, set from the settings.** The CSS keeps `prefers-color-scheme`, so the app page, the artifacts and the artifact kit follow with no change of their own.
- **The settings are one file, `settings.json`, that the main process reads and writes:** appearance, default model, default effort. The widths and the collapsed state of the columns stay in `localStorage`, as the collapsed state does today.
- **"Delete all data" stops each session and each local server, deletes the known entries of the data folder by name, clears the storage of the window, and starts the app again.** Each deleted path goes through `directChild` against the data folder. The app never deletes the data folder itself or a path that it did not create.
- **The Connectors page has a list on the left and a detail area on the right.** This change fills them for remote connectors.

## Risks / Trade-offs

- `session/new` does not return the model and effort options without a prompt (P1 fails) → the prototype runs before the work on the menus. On a failure the menus are not built, and the owner decides.
- The usage report differs from what the fake agent sends → the owner runs P3 with a real model before the usage display counts as accepted. The display shows nothing when no report arrives.
- Many mounted artifact frames use too much memory → P5 measures 1, 5 and 10 tabs and the owner judges the numbers. The fallback is to keep only the active frame, which loses typed text on a tab switch. P5 measured 64.0 MB for 1 frame, 144.9 MB for 5 frames and 249.4 MB for 10 frames, and 38.3 MB with no frame: the footprint of all renderer processes, median of 5 runs (`apps/desktop/e2e/artifact-frames-memory.spec.ts`).
- No limit on running sessions: each one is an adapter process and a `claude` process, and each one uses the subscription of the owner → the owner chose this. Idle sessions that are not on the screen hold no process.
- A search without an index gets slow with many long sessions → a task measures 200 sessions of 200 messages. The result goes into this file. An index is a later change.
- Messages are on disk as plain text, and tool arguments can hold data of the user → the same data is already in the session files of Claude Code. The folder is inside the data folder of the app.
- An approval on disk is a new target → one owner of the file (the main process), the two path checks, and one failing test for each check (goal S1).
- A delete of all data is a recursive delete → deletes go by name through `directChild`. No test runs a broken path check together with a delete; such a break is argued from the code or tested against pure functions, as the rule from the incident of 2026-12-23 says.
- A resume of a session whose connector list changed: the context of the agent names tools that no longer exist → the call fails with "not connected", which the agent can read.
- A "permanent" delete leaves the session file of Claude Code on disk → the owner chose this. The delete confirmation does not claim more than it does.
- The spec and this design are in a public repo → the owner chose this. The files hold no ticket id and no secret.

## Open Questions

The owner deferred these. None of them changes the specs or the tasks of this change.

- The browser in the right column, for the user and for the agent, and the protection of the agent against the content of web pages.
- The second provider and its two forms.
- A change of model in the middle of a session.
