# Seatbelt sandbox spike

This script measures what a Node.js process can do under macOS Seatbelt (`sandbox-exec`) with a deny-default profile. It is not product code. The results and their meaning are in [`devdoc/decisions/local-server.md`](../../devdoc/decisions/local-server.md).

## Requirements

- macOS.
- `pnpm install` in the repo root. The script uses the Electron of `apps/desktop`. When the Electron binary is missing, the first run downloads it into `node_modules`.

## Run

```sh
sh spikes/seatbelt-sandbox/run.sh
```

The script sends no prompt to a model and needs no account.

## What the script does

It first makes a new folder under the system temp folder, with a `code`, a `data` and an `outside` folder. It writes only there and deletes nothing. It starts a listener on `127.0.0.1:47912` for 30 seconds, as a target that the sandbox must not reach. Then it prints seven runs:

1. `probe.mjs` under `listen.sb` with Node.js. The probe tries 19 actions and prints `ALLOWED` or `denied` for each.
2. The same probe with Electron as Node.js.
3. The files that the two sandboxed runs wrote.
4. A `curl` from outside the sandbox to the sandboxed listener.
5. `echo.mjs` under `stdio.sb`, which has no network rule.
6. Node.js under `listen.sb` from a working folder that the profile does not allow.
7. `probe.mjs` without a sandbox, as the control. The control connects to `1.1.1.1:443` and looks up `example.com`.
