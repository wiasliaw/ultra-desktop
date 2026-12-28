export const CHECK_MS = 100
export const STALL_LIMIT_MS = 5_000
export const GROWTH_LIMIT_MB = 256
export const GROWTH_WINDOW_MS = 10_000

/** The shared numbers: the main thread counts its turns, and the watchdog counts how often it ended all servers. */
export const BEATS = 0
export const SWEEPS = 1

export interface WatchdogMessage {
  readonly pid: number
  readonly runs: boolean
}
