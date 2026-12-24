# Rules for agents

* This repo is public. Commits, PR titles and descriptions, branch names, and code comments must not contain task tracker content, ticket IDs, or keywords that link to the task tracker automatically.
* Do not commit any secret, token, or API key.
* After you open a PR, move the ticket to In Review and add a comment with the PR link to the ticket.
* Agents own this codebase. The product owner does not review code. The product owner judges the result as a user of the app.
* Every PR gets a review from a separate agent session that did not write the code. That session runs `/code-review`. Merge the PR yourself when the review has no blocking finding and CI passes at the current head.
* When the review finds a point that needs a decision: decide, and record the decision and the reason in the PR. Ask the product owner only before an action that you cannot undo.
* Do not send a prompt to a real model through the app, the ACP adapter, the acceptance script, or a `claude` process that you start. The agent CLI signs in with the product owner's Claude account, and each prompt uses the owner's subscription. Verify only the steps that need no model: the real adapter up to ACP `session/new`, and fake agents and fake MCP servers for all other steps. A direct call to a model API with a credential of the owner is also a prompt. Subagents and review sessions that your own harness starts are not covered: they do the work, they do not test the app. Write this rule into the brief of every subagent and every reviewer. The product owner runs the steps that need a real model.
* A PR that changes credentials, the artifact sandbox, or a permission check must keep or add a test that fails when the protection breaks.
* A PR that changes what the user sees must include a screenshot or a recording from the real app.
* After the merge, add a comment to the ticket that says what the product owner can now do in the app and how to try it. Keep the ticket in In Review. The product owner moves it to Done.
* No release exists. Do not keep backward compatibility, migration code, or deprecated paths. Redesign or rewrite existing code when the result is simpler.
* When the ticket is unclear or contradicts itself: add a comment to the ticket that states the problem, and move the ticket back to Todo.
* When the execution environment cannot do the task: keep the ticket in Todo and add a comment that explains why.

## Workspace packages

* Code under `packages/**` must not import `electron` and must not import files under `apps/**`.
* `packages/mcp-gateway` and `packages/agent-runner` must not depend on other workspace packages.
* A module becomes a package only when it meets one of these conditions: it has a rule that forbids an import, or two or more places use it. Put all other modules in `apps/desktop`.
* Every package sets `"private": true` in its `package.json`.
