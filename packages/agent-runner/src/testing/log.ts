import type { ContentBlock, RequestPermissionOutcome } from '@agentclientprotocol/sdk'
import { appendFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'

export type FakeAgentLogEntry =
  | { type: 'prompt'; sessionId: string; prompt: ContentBlock[] }
  | ({ type: 'callTool'; sessionId: string; server: string; tool: string; arguments?: Record<string, unknown> } & (
      | { result: unknown }
      | { error: string }
    ))
  | { type: 'requestPermission'; sessionId: string; toolCallId: string; title: string; outcome: RequestPermissionOutcome }

export function appendFakeAgentLog(path: string, entry: FakeAgentLogEntry): void {
  appendFileSync(path, `${JSON.stringify(entry)}\n`)
}

export async function readFakeAgentLog(path: string): Promise<FakeAgentLogEntry[]> {
  const text = await readFile(path, 'utf8')
  return text
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as FakeAgentLogEntry)
}
