export type InTurn = <T>(key: string, work: () => Promise<T>) => Promise<T>

/** Runs the work for one key one at a time, in the order of the calls. Work for another key does not wait. */
export function createTurns(): InTurn {
  const last = new Map<string, Promise<unknown>>()
  return (key, work) => {
    const run = (last.get(key) ?? Promise.resolve()).then(work, work)
    const settled = run.catch(() => undefined)
    last.set(key, settled)
    void settled.then(() => {
      if (last.get(key) === settled) last.delete(key)
    })
    return run
  }
}
