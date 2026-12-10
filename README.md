# Ultra Desktop

Ultra Desktop is a macOS desktop app built with Electron, React, TypeScript, and Vite.

This repo is public. It has no branch protection at the moment. See [AGENTS.md](AGENTS.md) for the commit and PR rules.

## Local commands

Run `pnpm install` first to install the dependencies.

| Command | Purpose |
| --- | --- |
| `pnpm dev` | Start the app |
| `pnpm test` | Run the unit tests (Vitest) |
| `pnpm test:e2e` | Build the app, then run the Electron integration tests with Playwright |

`pnpm install` does not download the Electron binary. `pnpm dev` and `pnpm test:e2e` download it on the first launch.

## CI

GitHub Actions runs three jobs on macOS:

- `unit-test`: runs `pnpm test`.
- `e2e-test`: runs `pnpm test:e2e`.
- `secret-scan`: scans the full git history with gitleaks and fails when it finds a secret.
