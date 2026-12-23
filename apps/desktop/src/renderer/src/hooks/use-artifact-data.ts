import { useCallback, useEffect, useRef, useState } from 'react'
import { fillArgs, fillText, lookup, type Scope } from '../../../shared/artifact-template'
import type { UiCall, UiSource } from '../../../shared/artifact-ui'
import type { DeclarativeArtifactView } from '../../../shared/artifacts'

export interface SourceState {
  readonly rows?: readonly unknown[]
  readonly error?: string
}

interface ToolAnswer {
  readonly content?: readonly { readonly type: string; readonly text?: string }[]
  readonly structuredContent?: unknown
  readonly isError?: boolean
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

async function callTool(artifactId: string, { connector, tool }: { connector: string; tool: string }, args: unknown): Promise<unknown> {
  const answer = await window.ultra.artifacts.callTool(artifactId, connector, tool, args)
  if (!answer.ok) throw new Error(answer.message)
  const { content = [], structuredContent, isError } = answer.result as ToolAnswer
  const text = content.flatMap((block) => (block.type === 'text' ? [block.text ?? ''] : [])).join('\n')
  if (isError) throw new Error(text || 'The tool reported an error.')
  return structuredContent ?? parseJson(text)
}

function compare(a: unknown, b: unknown): number {
  if (typeof a === 'number' && typeof b === 'number') return a - b
  return String(a ?? '').localeCompare(String(b ?? ''), undefined, { numeric: true })
}

async function readSource(artifactId: string, source: UiSource): Promise<readonly unknown[]> {
  const data = await callTool(artifactId, source, source.args)
  const rows = source.path ? lookup(data, source.path) : data
  if (!Array.isArray(rows)) throw new Error(`${source.tool} returned no list${source.path ? ` at "${source.path}"` : ''}.`)
  if (!source.sort) return rows
  const { by, direction } = source.sort
  const sign = direction === 'desc' ? -1 : 1
  return [...(rows as unknown[])].sort((a, b) => sign * compare(lookup(a, by), lookup(b, by)))
}

/** Loads the data sources of a declarative artifact and runs its calls. Every call passes the gate in the main process. */
export function useArtifactData({ id, updatedAt, ui }: DeclarativeArtifactView) {
  const [sources, setSources] = useState<Readonly<Record<string, SourceState>>>({})
  const newest = useRef(new Map<string, { readonly turn: number; readonly done: Promise<void> }>())

  const load = useCallback(
    (source: UiSource): Promise<void> => {
      const turn = (newest.current.get(source.id)?.turn ?? 0) + 1
      const read = readSource(id, source).then(
        (rows): SourceState => ({ rows }),
        (error: unknown): SourceState => ({ error: messageOf(error) })
      )
      const done = read.then((next) => {
        // A newer load of the same source brings newer data: wait for that one.
        const latest = newest.current.get(source.id)
        if (latest && latest.turn !== turn) return latest.done
        setSources((current) => ({ ...current, [source.id]: next.error === undefined ? next : { ...current[source.id], ...next } }))
      })
      newest.current.set(source.id, { turn, done })
      return done
    },
    [id]
  )

  // The spec changes only when the artifact does, so updatedAt stands for it.
  const reload = useCallback(async () => {
    await Promise.all(ui.data.map(load))
  }, [updatedAt, load])

  useEffect(() => void reload(), [reload])

  /** Runs a call, loads the data again, and returns the success message. Without a call it only loads the data. */
  const run = useCallback(
    async (call: UiCall | undefined, scope: Scope): Promise<string | undefined> => {
      const result = call && (await callTool(id, call, fillArgs(call.args, scope)))
      await reload()
      return call?.success && fillText(call.success, { ...scope, result })
    },
    [id, reload]
  )

  return { sources, run }
}
