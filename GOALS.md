# Goals

The owner agreed to each number on 2027-01-02. A baseline that nobody measured yet has a task in the change that measures it.

## 專案目標

| # | 目標（使用者結果） | 指標與量法 | 目前基準 | 目標值 | 底線（不能退步） |
|---|---|---|---|---|---|
| G1 | Code that the agent writes stays inside the walls of the app while the app changes. | The number of protection tests on `main`, and the number that fail. Count with `pnpm test` and `pnpm test:e2e`. | 210 on `main` (`80b641d`): 172 unit tests, 38 e2e tests. None of them is skipped. Unit: 0 fail in `pnpm test`. E2e: 0 fail in CI run 53277324251 at `a3e1e36` of PR #28, which holds the same 38 e2e tests: 121 passed, 0 failed, and the 7 skipped tests (P5 and the screenshots) are not in the list. List and rules: [protection-tests.md](openspec/changes/rework-app-shell/protection-tests.md), made by `node scripts/count-protection-tests.mjs`. | No protection test removed. 0 failures. | The count never goes down. 0 failures. |
| G2 | The user returns to any earlier session and continues it without a wait that they notice. | Time from the click on an idle session to (a) its messages on the screen and (b) a message box that accepts a message. Measure in an e2e test with the fake agent. | None. The app has one session today. | (a) 200 ms. (b) 2 s. | (a) 200 ms. (b) 2 s. |
| G3 | Each behavior that the user can see keeps working after later changes. | The share of Scenarios in `openspec/specs/` that have at least one e2e test with the fake agent. | None. No spec exists today. | 100%. | 100%. |

## 子系統目標

### Session approvals

| # | 目標（使用者結果） | 指標與量法 | 目前基準 | 目標值 | 底線（不能退步） |
|---|---|---|---|---|---|
| S1 | An approval on disk gives the agent no call that the user did not allow. | Each check on the stored approval has one test that fails when the check is broken. Count the checks and the tests. | None. The approval is in memory today. | One failing test for each check. | One failing test for each check. |

### Screens

| # | 目標（使用者結果） | 指標與量法 | 目前基準 | 目標值 | 底線（不能退步） |
|---|---|---|---|---|---|
| U1 | Each screen is correct at the smallest and the default window size, in the light and the dark appearance. | Each new screen has four screenshots from the real app: 1280x800 and 940x560, light and dark. Count the files in `devdoc/screenshots/`. | 23 screenshots of the old screens. None of the new ones. | Four for each new screen. | Four for each new screen. |
