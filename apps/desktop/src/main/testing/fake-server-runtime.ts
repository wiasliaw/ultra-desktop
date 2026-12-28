import type { Program, RunStatus, ServerRuntime } from '../server-runtime'

export interface FakeServerRuntime extends ServerRuntime {
  /** What happened, in order: `start <id>`, `call <id> <tool> <args>`, `stop <id>`, `close`. */
  readonly log: string[]
  /** The programs that did not stop, by id. */
  readonly programs: ReadonlyMap<string, Program>
  /** What the next starts report. */
  startsWith: RunStatus
  /** Runs before each call answers. */
  duringCall: (program: Program) => Promise<void>
  /** Runs before each stop is over, as a last change of the storage does. */
  duringStop: (program: Program) => Promise<void>
}

/** Stands in for the windows of the servers. It runs no program. */
export function createFakeServerRuntime(): FakeServerRuntime {
  const programs = new Map<string, Program>()
  const log: string[] = []
  const runtime: FakeServerRuntime = {
    log,
    programs,
    startsWith: { state: 'running' },
    duringCall: async () => undefined,
    duringStop: async () => undefined,
    async start(program) {
      log.push(`start ${program.id}`)
      if (programs.has(program.id)) throw new Error(`${program.id} did not stop`)
      programs.set(program.id, program)
      program.onStatus(runtime.startsWith)
    },
    async call(id, tool, args) {
      log.push(`call ${id} ${tool} ${args}`)
      await runtime.duringCall(programs.get(id)!)
      return { ok: true, json: '"called"' }
    },
    async stop(id) {
      const program = programs.get(id)
      if (!program) return
      log.push(`stop ${id}`)
      await runtime.duringStop(program)
      programs.delete(id)
    },
    close() {
      log.push('close')
      programs.clear()
    }
  }
  return runtime
}
