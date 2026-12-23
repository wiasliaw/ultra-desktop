import type { ToolKind } from '@agentclientprotocol/sdk'
import { z } from 'zod'

const toolKind = z.enum([
  'read',
  'edit',
  'delete',
  'move',
  'search',
  'execute',
  'think',
  'fetch',
  'switch_mode',
  'other'
]) satisfies z.ZodType<ToolKind>

const step = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('say'), text: z.string().min(1) }),
  z.strictObject({ type: z.literal('think'), text: z.string().min(1) }),
  z.strictObject({ type: z.literal('wait'), ms: z.number().int().nonnegative() }),
  z.strictObject({ type: z.literal('exit'), code: z.number().int().min(0).max(255) }),
  z.strictObject({
    type: z.literal('callTool'),
    server: z.string().min(1),
    tool: z.string().min(1),
    arguments: z.record(z.string(), z.unknown()).optional()
  }),
  z.strictObject({
    type: z.literal('requestPermission'),
    title: z.string().min(1),
    kind: toolKind.optional(),
    rawInput: z.record(z.string(), z.unknown()).optional()
  }),
  z.strictObject({ type: z.literal('end') })
])

type Step = z.infer<typeof step>
export type TurnStep = Exclude<Step, { type: 'end' }>

const script = z
  .array(step)
  .refine((steps) => steps.length === 0 || steps.at(-1)?.type === 'end', {
    message: 'the last step must be an end step'
  })
  .transform((steps) => {
    const turns: TurnStep[][] = []
    let turn: TurnStep[] = []
    for (const s of steps) {
      if (s.type === 'end') {
        turns.push(turn)
        turn = []
      } else {
        turn.push(s)
      }
    }
    return turns
  })

export type FakeAgentScript = z.input<typeof script>

export function parseFakeAgentScript(json: unknown): TurnStep[][] {
  const result = script.safeParse(json)
  if (!result.success) {
    throw new Error(`Invalid fake agent script:\n${z.prettifyError(result.error)}`)
  }
  return result.data
}
