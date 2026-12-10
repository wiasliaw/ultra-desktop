# Ultra Desktop

Ultra Desktop 是 macOS 桌面應用程式，使用 Electron、React、TypeScript 與 Vite。

這個 repo 是公開的。目前沒有分支保護（branch protection）。commit 與 PR 的規則見 [AGENTS.md](AGENTS.md)。

## 本機指令

先執行 `pnpm install` 安裝相依套件。

| 指令 | 用途 |
| --- | --- |
| `pnpm dev` | 啟動應用程式 |
| `pnpm test` | 執行單元測試（Vitest） |
| `pnpm test:e2e` | 建置應用程式，再用 Playwright 執行 Electron 整合測試 |

Electron 套件沒有安裝腳本，`pnpm install` 不會下載 Electron 執行檔。第一次執行 `pnpm dev` 之前，先執行 `node node_modules/electron/install.js`。`pnpm test:e2e` 啟動 Electron 時會自動下載。

## CI

GitHub Actions 在 macOS 上執行三個 job：

- `unit-test`：執行 `pnpm test`。
- `e2e-test`：執行 `pnpm test:e2e`。
- `secret-scan`：用 gitleaks 掃描整個 git 歷史，找到 secret 就失敗。
