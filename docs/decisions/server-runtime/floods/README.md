# Loops that flood the main process

This branch does not merge. It keeps the code that compared the forms of the runtime for `docs/decisions/server-runtime.md` on `main`.

- The commit before this one is the first form: the program runs in the page of a hidden window. `../compare-forms.cjs` compares it with the forms that lost in the first round.
- This commit adds the watchdog of the chosen form to the first form, and the loops in this folder.

A loop can take many GB of memory in seconds. `run.mjs` runs one loop at a time and ends the app when its processes together hold more than 2 GB. Do not run two copies.

Build the app with `pnpm build` in the repo root. Then run from this folder:

```
node run.mjs page      # the loop in the page itself, with no watchdog
node run.mjs frame     # the loop in a sandboxed child frame of the page
node run.mjs worker    # the loop in a dedicated Worker that keeps its globals
node run.mjs app       # the loop as a tool of a server, in the runtime of the built app
```

A list of names runs only these loops, for example `node run.mjs app title,window-open`. `APP_DIR` runs the loops against another checkout: `APP_DIR=../ultra-desktop/apps/desktop node run.mjs app` measures the chosen form on `main`.

`reach.cjs` checks the other side: a program calls each function that it can reach in the chosen form, and the main process counts what arrives. Run it from `apps/desktop` of a built checkout of the chosen form:

```
ULTRA_USER_DATA_DIR=$(mktemp -d) node_modules/.bin/electron \
	-r <this folder>/reach.cjs . -ApplePersistenceIgnoreState YES
```
