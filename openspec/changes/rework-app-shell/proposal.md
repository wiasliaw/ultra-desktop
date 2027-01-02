# Proposal

## Why

The app holds one chat, lists artifacts and connectors inside the sidebar, and shows one artifact at a time. The owner needs several sessions that run at the same time, a choice of model and effort for each session, and a right panel that holds several items. This change serves goals G1, G2 and G3 of `GOALS.md`.

The owner reviewed a static mockup of every screen on 2027-01-02 and accepted it. The mockup is the visual reference for this change: `mockup.html` in this folder. It is one static file with fake data. It keeps no state and makes no request.

## What Changes

- The window has three columns. The left column holds the navigation and the session list. The middle column holds one of four views: a session, the Artifacts page, the Connectors page or the Settings page. The right column holds the tabs of the session on the screen.
- The left and the right column can each collapse, and the user can drag the width of each. The app keeps the widths and the collapsed state between starts.
- The app keeps a list of sessions. The user can return to a session and continue it. Several sessions can run at the same time, with no limit.
- The session list has date groups, a search over titles and messages, and four marks for a row: running, needs approval, finished and not read, failed.
- A session row has four actions: rename, pin, archive, delete. Archive and delete are not available while the session runs. They are available while the session waits for an approval: the app denies the waiting call and stops the agent first.
- The first title of a session is the date and a number that starts at 1 each day, for example `2027-01-02 #3`.
- The app stores the messages of each session itself.
- The message box has a model menu and an effort menu. Both lock after the first message of a session. The message box shows how much of the context window the session uses.
- "Allow for this session" stays valid when the user returns to the session and after the app starts again. The record is on disk. A permanent delete of the session deletes the record.
- A session uses the connector list of the moment when the app resumes it. The banner for changed connectors gets a "Reload connectors" button that resumes the same session.
- The right column shows one tab for each open artifact. The tabs belong to the session. The app does not restore them after a restart.
- A button that shows and hides the right column is always present in the session view. The open state belongs to the session.
- The Artifacts page lists every artifact. A click shows the artifact inside the page, in the whole middle column.
- The Connectors page holds the management of the remote connectors. It has a list and a detail area, so that the later work on the local server screens can add its rows and its detail view there.
- The Settings page has four parts: appearance (Light, Dark, System), provider (Claude Code, with the install and sign-in state), the default model and effort of a new session, and data (location, "Reveal in Finder", "Delete all data").
- UI text uses one word for a conversation: session. "New chat" becomes "New session", "Allow for this chat" becomes "Allow for this session", "Restart conversation" becomes "Restart session".
- **BREAKING** The app no longer opens an artifact when the agent creates or updates it. An artifact opens only after a click of the user.
- **BREAKING** The sidebar no longer lists artifacts and connectors. Both move to their pages.
- **BREAKING** A session is no longer bound to the connectors that existed at its start. The earlier decision "a chat talks only to the servers it started with" ends. The rule that one approval counts for one tool at one server URL stays.
- **BREAKING** "New session" no longer discards the session on the screen.

Not in this change:

- A browser in the right column. The owner wants it later, for the user and for the agent.
- A change of model or effort in the middle of a session.
- A choice of the context window size.
- A second provider. The Settings page has the Provider part, with Claude Code as its only entry.
- The screens of the local server: the chat card, the approval screen, the states and the data actions. That work starts after this change and uses the Connectors page.
- System notifications, a restore of tabs after a restart, a limit on running sessions, a delete of single kinds of data.
- A delete of the session files that Claude Code keeps.

## Capabilities

### New Capabilities

- `app-shell`: the three columns, their collapse and resize, the navigation between the four views of the middle column, and the one word for a conversation in the UI text.
- `sessions`: the session list, its groups, search, marks and row actions, titles, stored messages, several running sessions, the return to a session, and the reload of connectors in a session.
- `session-tool-approval`: the approval that the user gives for one tool in one session, how long it stays valid, where the app keeps it, and when the app deletes it.
- `model-selection`: the model menu and the effort menu of the message box, their lock, their defaults, and the display of the context usage.
- `artifact-viewing`: the two places that show an artifact (a tab of a session in the right column, and the Artifacts page), what opens an artifact, and the button of the right column.
- `connectors-page`: the page that lists the connectors and manages the remote ones.
- `settings`: the Settings page and its four parts.

### Modified Capabilities

無

## Impact

- Renderer: each component under `apps/desktop/src/renderer/src/components/shell`, `chat`, `artifacts` and `connectors` changes or moves. New pages and a new session list.
- Main process: `chat-service.ts` holds one conversation today and must hold many. New stores on disk for sessions, messages, session approvals and settings. The stores for approvals fall under the `AGENTS.md` rule on permission checks: each protection needs a test that fails when the protection breaks.
- `packages/agent-runner`: it must resume a session and must read and set the model and the effort of a session.
- IPC and preload: new channels for sessions, settings and the model options.
- New dependencies from shadcn/ui: `dropdown-menu`, `select`, `tabs`, `resizable`, `alert-dialog`, with their Radix packages and `react-resizable-panels`.
- Tests: the e2e tests that look for the sidebar lists, the automatic open of an artifact, or the old UI text must change. No protection test is removed.
- Screenshots in `devdoc/screenshots/` are made again.
- Three facts are not verified and need a prototype before the work that depends on them:
  - whether ACP `session/new` returns the list of models and efforts without a prompt. When it does not, the menus are not built and the owner decides.
  - the memory that several artifact frames use at the same time.
  - the content and the moment of the usage report. This needs a real model, so the owner runs it. A fake agent can send the same event before that.
