# The form of an artifact

Date: 2026-12-23. Status: decided.

## Decision

An artifact is an HTML page that the agent writes. The app shows it in a sandboxed frame and gives it a kit: the theme of the app, styles for plain HTML elements, and one function, `ultra.callTool`.

The other candidate, a declarative UI that the app renders with its own components, lost. Its prototype is the commit `a21ca0ef8a66` on the branch `prototype/declarative-artifacts`. That branch does not merge.

## The two candidates

| | Sandboxed HTML with a kit (chosen) | Declarative UI (rejected) |
|---|---|---|
| The agent writes | HTML, CSS and script | A JSON tree of 12 node types |
| The app renders it | In a frame with no network and no app API | With its own components, in the app page |
| A tool call | `ultra.callTool`, checked by the main process | A node names the call; checked by the same code |

Both prototypes ran in the real app. A fake agent built the same two artifacts in each form: a notes board with a form, and a task table with a status control in each row, a filter and a summary.

## Screenshots from the real app

Notes board, after one note was added:

| Sandboxed HTML (chosen) | Declarative UI (rejected) |
|---|---|
| ![](artifact-form/sandbox-notes-light.png) | ![](artifact-form/declarative-notes-light.png) |
| ![](artifact-form/sandbox-notes-dark.png) | ![](artifact-form/declarative-notes-dark.png) |

Task triage, after one status change:

| Sandboxed HTML (chosen) | Declarative UI (rejected) |
|---|---|
| ![](artifact-form/sandbox-tasks-light.png) | ![](artifact-form/declarative-tasks-light.png) |
| ![](artifact-form/sandbox-tasks-dark.png) | ![](artifact-form/declarative-tasks-dark.png) |

## Measurements

| | Sandboxed HTML | Declarative UI |
|---|---|---|
| App code for the form | 563 lines (kit 426, document, protocol and frame 137) | 930 lines (schema, checks, renderer and data hook 751, added components 179) |
| Instructions for the agent | 1,345 characters | 3,236 characters |
| Notes board, as the agent writes it | 2,308 characters | 931 characters |
| Task triage, as the agent writes it | 2,394 characters | 860 characters |
| Node types that both artifacts share | not applicable | 3 of 12 |

## Why the declarative UI lost

1. **Each new kind of artifact needs a change to the app.** The two artifacts share 3 of the 12 node types. A chart, a master and detail view, and drag to reorder all need new node types and new app code. With HTML the agent writes them without a change to the app. The goal is an agent that builds the UI that the user asks for, so this weighs most.
2. **The look is the same.** The kit gives plain HTML the fonts, colours, spacing and controls of the app, in the light and the dark appearance. The screenshots above show no difference that a user notices. The main argument for app components does not hold.
3. **The frame is a stronger wall.** The HTML runs in another process, with no network, no host name lookup, no storage and no app API. A declarative artifact shares the page and the API of the app, so a flaw in the renderer affects the whole app.

## What the declarative UI did better

These points are real, and the chosen form does not have them:

- The app checks the whole artifact when the agent creates it. A wrong field name or a tool that is not declared comes back as an error that the agent can fix.
- No agent script runs. A write happens only after an action of the user. In the chosen form, a script can call an approved tool when the artifact opens, or many times. The approval screen says so. To limit this, the approval covers one version of the artifact: when the agent changes the page or the tool list, each tool that can change data needs a new approval.
- The app provides the loading, empty and error states. In the chosen form the agent writes them, and a careless agent can leave them out.
- When the agent updates an artifact, text that the user typed stays. In the chosen form the frame loads again.
- The agent writes about 60% less for the same artifact.

## Limits of the evidence

- A fake agent wrote both artifacts from text that we wrote. No real model wrote an artifact in the chosen form during this work.
- One real model wrote four declarative artifacts from the tool description alone, and the app accepted all four. This ran once, and the chosen form had no such run.
- The estimates for a chart, a master and detail view and drag to reorder come from reading the code. Nobody built them.
