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

const usage = {
  used: z.number().int().nonnegative(),
  size: z.number().int().positive()
}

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
  z.strictObject({ type: z.literal('usage'), ...usage }),
  z.strictObject({
    type: z.literal('end'),
    usage: z.strictObject({ ...usage, costUsd: z.number().nonnegative().optional() }).optional()
  })
])

type Step = z.infer<typeof step>
type EndStep = Extract<Step, { type: 'end' }>
export type TurnStep = Exclude<Step, { type: 'end' }>
export type Turn = { steps: TurnStep[]; usage?: EndStep['usage'] }

const choices = {
  currentValue: z.string().min(1),
  options: z
    .array(z.strictObject({ value: z.string().min(1), name: z.string().min(1), description: z.string().min(1).optional() }))
    .min(1)
}
const currentValueIsAChoice = [
  (option: { currentValue: string; options: { value: string }[] }) =>
    option.options.some(({ value }) => value === option.currentValue),
  { message: 'currentValue must be the value of one of the options' }
] as const

const select = z.strictObject(choices).refine(...currentValueIsAChoice)
const otherOption = z
  .strictObject({
    id: z.string().min(1),
    name: z.string().min(1),
    description: z.string().min(1).optional(),
    category: z.string().min(1).optional(),
    ...choices
  })
  .refine(...currentValueIsAChoice)

const configOptions = z
  .strictObject({ model: select.optional(), effort: select.optional(), others: z.array(otherOption).optional() })
  .refine(
    ({ model, effort, others = [] }) => {
      const ids = [...(model ? ['model'] : []), ...(effort ? ['effort'] : []), ...others.map((option) => option.id)]
      return new Set(ids).size === ids.length
    },
    { message: 'each config option needs its own id' }
  )

const script = z.strictObject({
  configOptions: configOptions.optional(),
  steps: z
    .array(step)
    .refine((steps) => steps.length === 0 || steps.at(-1)?.type === 'end', {
      message: 'the last step must be an end step'
    })
    .transform((steps) => {
      const turns: Turn[] = []
      let turn: TurnStep[] = []
      for (const s of steps) {
        if (s.type === 'end') {
          turns.push({ steps: turn, usage: s.usage })
          turn = []
        } else {
          turn.push(s)
        }
      }
      return turns
    })
}).transform(({ configOptions, steps }) => ({ configOptions, turns: steps }))

export type FakeAgentScript = z.input<typeof script>
export type ParsedScript = z.output<typeof script>

export function parseFakeAgentScript(json: unknown): ParsedScript {
  const result = script.safeParse(json)
  if (!result.success) {
    throw new Error(`Invalid fake agent script:\n${z.prettifyError(result.error)}`)
  }
  return result.data
}
