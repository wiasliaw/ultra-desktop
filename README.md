# Ultra Desktop

Ultra Desktop 是 macOS 桌面應用程式，使用 Electron、React、TypeScript 與 Vite。

這個 repo 是公開的。目前沒有分支保護（branch protection）。commit 與 PR 的規則見 [AGENTS.md](AGENTS.md)。

## 本機指令

先執行 `npm ci` 安裝相依套件。

| 指令 | 用途 |
| --- | --- |
| `npm run dev` | 啟動應用程式 |
| `npm test` | 執行單元測試（Vitest） |
| `npm run test:e2e` | 建置應用程式，再用 Playwright 執行 Electron 整合測試 |

npm 設定 `ignore-scripts=true` 時，`npm ci` 不會下載 Electron。這時執行 `node node_modules/electron/install.js`。

## CI

GitHub Actions 在 macOS 上執行三個 job：

- `unit-test`：執行 `npm test`。
- `e2e-test`：執行 `npm run test:e2e`。
- `secret-scan`：用 gitleaks 掃描整個 git 歷史，找到 secret 就失敗。
