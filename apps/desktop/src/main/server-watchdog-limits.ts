export const CHECK_MS = 100
export const STALL_LIMIT_MS = 5_000
export const GROWTH_LIMIT_MB = 256
export const GROWTH_WINDOW_MS = 10_000

export interface WatchdogMessage {
  readonly pid: number
  readonly runs: boolean
}
