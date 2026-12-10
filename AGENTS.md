# 執行規則

* 這個 repo 是公開的。commit、PR 標題與描述、分支名稱、程式註解都不得寫入任務追蹤系統的內容、票號，或會自動連到任務追蹤系統的關鍵字。
* 不得 commit 任何 secret、token、API key。
* 開 PR 後，把票改成 In Review，在票上留言附 PR 連結。
* 審查等級是 Human Review：不得自行合併。
* 審查等級是 Agent Review：由另一個 agent 工作階段跑 `/engineering:code-review`，CI 通過後才能合併。Repo 沒有分支保護時，由產品負責人合併。審查時發現需要人判斷，就升級成 Human Review。
* 票有不清楚或矛盾的地方：在票上留言寫出問題，票改回 Todo。
* 執行環境做不到時：票留在 Todo，留言說明。
