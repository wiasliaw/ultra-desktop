# Rules for agents

* This repo is public. Commits, PR titles and descriptions, branch names, and code comments must not contain task tracker content, ticket IDs, or keywords that link to the task tracker automatically.
* Do not commit any secret, token, or API key.
* After you open a PR, move the ticket to In Review and add a comment with the PR link to the ticket.
* Review level Human Review: do not merge the PR yourself.
* Review level Agent Review: a separate agent session runs `/engineering:code-review`. The PR can merge only after CI passes. When the repo has no branch protection, the product owner merges. When the review finds a point that needs a human decision, change the review level to Human Review.
* When the ticket is unclear or contradicts itself: add a comment to the ticket that states the problem, and move the ticket back to Todo.
* When the execution environment cannot do the task: keep the ticket in Todo and add a comment that explains why.

## Workspace packages

* Code under `packages/**` must not import `electron` and must not import files under `apps/**`.
* `packages/mcp-gateway` and `packages/agent-runner` must not depend on other workspace packages.
* A module becomes a package only when it meets one of these conditions: it has a rule that forbids an import, or two or more places use it. Put all other modules in `apps/desktop`.
* Every package sets `"private": true` in its `package.json`.
