export const CHECK_MS = 100
export const STALL_LIMIT_MS = 5_000
export const GROWTH_LIMIT_MB = 256
export const GROWTH_WINDOW_MS = 10_000

export type WatchdogMessage =
  /** One shared number for this process. The thread sets it to 1 before it ends the process. */
  | { readonly pid: number; readonly runs: true; readonly ended: SharedArrayBuffer }
  | { readonly pid: number; readonly runs: false }
