# Ultra Desktop

Ultra Desktop is a macOS desktop app built with Electron, React, TypeScript, and Vite. The UI uses Tailwind CSS v4 and shadcn/ui components, which live in `apps/desktop/src/renderer/src/components/ui`.

This repo is public. It has no branch protection at the moment. See [AGENTS.md](AGENTS.md) for the commit and PR rules.

## Repo layout

The repo is a pnpm workspace.

```
pnpm-workspace.yaml
package.json              workspace root: scripts and shared dev tooling only
apps/desktop/             the Electron app
packages/mcp-gateway/     MCP gateway package
packages/agent-runner/    agent runner package
spikes/                   experiments outside the workspace, each with its own README
devdoc/                   documents for developers: decisions, measurements, screenshots of the app
doc/                      documents for the users of the app
```

Put a document for the people who build or review the code in `devdoc/`. Put a document for the people who use the app in `doc/`.

Code in `packages/**` must not import `electron` or files under `apps/**`. The `typecheck` command enforces this rule. See [AGENTS.md](AGENTS.md) for the full package rules.

## Local commands

Run `pnpm install` first to install the dependencies. Run each command from the repo root.

| Command | Purpose |
| --- | --- |
| `pnpm dev` | Start the app |
| `pnpm build` | Build the app into `apps/desktop/out` |
| `pnpm test` | Run the unit tests (Vitest) of all workspace packages |
| `pnpm typecheck` | Type-check the app and each package in `packages/` |
| `pnpm test:e2e` | Build the app, then run the Electron integration tests with Playwright |
| `pnpm --filter ultra-desktop screenshots` | Build the app, then write screenshots of the real app to `devdoc/screenshots/` |

`pnpm install` does not download the Electron binary. `pnpm dev` and `pnpm test:e2e` download it on the first launch.

## CI

GitHub Actions runs three jobs on macOS:

- `unit-test`: runs `pnpm typecheck` and `pnpm test`.
- `e2e-test`: runs `pnpm test:e2e`.
- `secret-scan`: scans the full git history with gitleaks and fails when it finds a secret.
