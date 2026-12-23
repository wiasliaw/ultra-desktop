import { fileURLToPath } from 'node:url'

export { readFakeAgentLog, type FakeAgentLogEntry } from './log.ts'
export type { FakeAgentScript } from './script.ts'

export type FakeAgentCommand = { command: string; args: string[]; env: Record<string, string> }

export function fakeAgentCommand(options: { scriptPath: string; logPath: string }): FakeAgentCommand {
  if (process.versions.electron) {
    throw new Error(
      'fakeAgentCommand needs a Node process: inside Electron, process.execPath is the Electron binary. ' +
        'Callers inside Electron must build the command themselves: run src/testing/fake-agent.ts of this package ' +
        'with a Node executable and set FAKE_AGENT_SCRIPT and FAKE_AGENT_LOG'
    )
  }
  return {
    command: process.execPath,
    args: [fileURLToPath(new URL('./fake-agent.ts', import.meta.url))],
    env: { FAKE_AGENT_SCRIPT: options.scriptPath, FAKE_AGENT_LOG: options.logPath }
  }
}
