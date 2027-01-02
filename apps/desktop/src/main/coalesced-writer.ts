export interface CoalescedWriter<T> {
  /** Keeps `value` as the next state to write. A later value replaces it, so only the last one reaches the disk. */
  schedule(value: T): void
  /** Writes the last value at once, after the write that runs. Resolves when no value waits and no write runs. */
  flush(): Promise<void>
}

/**
 * Writes a state that changes many times a second. At most one write runs, two writes start at least `intervalMs`
 * apart, and the last value wins. A stream of 2,000 events then costs about 50 writes instead of 2,000, and a crash
 * loses at most the changes of the last interval.
 */
export function createCoalescedWriter<T>(
  write: (value: T) => Promise<void>,
  options: { readonly intervalMs: number; readonly onError: (error: unknown) => void }
): CoalescedWriter<T> {
  const { intervalMs, onError } = options
  let next: { readonly value: T } | undefined
  let running: Promise<void> | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let lastStart = Number.NEGATIVE_INFINITY

  function start(): void {
    clearTimeout(timer)
    timer = undefined
    if (running || !next) return
    const { value } = next
    next = undefined
    lastStart = Date.now()
    running = write(value)
      .catch(onError)
      .finally(() => {
        running = undefined
        if (next) arm()
      })
  }

  function arm(): void {
    if (timer || running) return
    timer = setTimeout(start, Math.max(0, lastStart + intervalMs - Date.now()))
  }

  return {
    schedule(value) {
      next = { value }
      arm()
    },
    async flush() {
      while (running || next) {
        if (running) await running
        else start()
      }
    }
  }
}
