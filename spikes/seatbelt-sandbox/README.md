# Seatbelt sandbox spike

This script measures what a Node.js process can do under macOS Seatbelt (`sandbox-exec`) with a deny-default profile. It is not product code. The results and their meaning are in [`docs/decisions/local-server.md`](../../docs/decisions/local-server.md).

## Requirements

- macOS.
- `pnpm install` in the repo root. The script uses the Electron of `apps/desktop`. When the Electron binary is missing, the first run downloads it into `node_modules`.

## Run

```sh
sh spikes/seatbelt-sandbox/run.sh
```

The script sends no prompt to a model and needs no account.

## What the script does

1. It makes a new folder under the system temp folder, with a `code`, a `data` and an `outside` folder. It writes only there and deletes nothing.
2. It starts a listener on `127.0.0.1:47912` for 30 seconds, as a target that the sandbox must not reach.
3. It runs `probe.mjs` under `listen.sb`, with Node.js and with Electron as Node.js. The probe tries 19 actions and prints `ALLOWED` or `denied` for each.
4. It lists the files that the sandboxed runs wrote.
5. It calls the sandboxed listener with `curl` from outside the sandbox.
6. It runs `echo.mjs` under `stdio.sb`, which has no network rule.
7. It runs `probe.mjs` without a sandbox, as the control. The control connects to `1.1.1.1:443` and looks up `example.com`.
