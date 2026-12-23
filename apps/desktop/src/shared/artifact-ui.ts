import { z } from 'zod'

const Name = z.string().regex(/^[A-Za-z][\w-]*$/, 'must start with a letter and hold only letters, digits, _ and -')
const Text = z.string().min(1)
const Scalar = z.union([z.string().min(1), z.number(), z.boolean()], { error: 'must be a non-empty string, a number or a boolean' })
const Args = z.record(z.string(), z.unknown()).default({})

const Condition = z.strictObject({ field: Text, equals: Scalar })
const Option = z.strictObject({ value: Scalar, label: Text })
const Call = z.strictObject({ connector: Text, tool: Text, args: Args, success: Text.optional() })

const Source = z.strictObject({
  id: Name,
  connector: Text,
  tool: Text,
  args: Args,
  path: Text.optional(),
  sort: z.strictObject({ by: Text, direction: z.enum(['asc', 'desc']) }).optional()
})

const FIELD_TYPES = ['text', 'textarea', 'select', 'checkbox']
const Field = z.discriminatedUnion(
  'type',
  [
    z.strictObject({ type: z.enum(['text', 'textarea']), name: Name, label: Text, required: z.boolean().default(false), placeholder: z.string().optional() }),
    z.strictObject({ type: z.literal('select'), name: Name, label: Text, required: z.boolean().default(false), options: z.array(Option).min(1) }),
    z.strictObject({ type: z.literal('checkbox'), name: Name, label: Text })
  ],
  { error: `a field needs a "type": ${FIELD_TYPES.join(', ')}` }
)

const Leaf = [
  z.strictObject({ type: z.literal('heading'), text: Text }),
  z.strictObject({ type: z.literal('text'), text: Text, style: z.enum(['strong', 'muted', 'badge']).optional() }),
  z.strictObject({
    type: z.literal('counts'),
    source: Name,
    parts: z.array(z.strictObject({ where: Condition.optional(), label: Text, plural: Text.optional() })).min(1),
    style: z.enum(['badge']).optional()
  }),
  z.strictObject({ type: z.literal('button'), label: Text, call: Call.optional() }),
  z.strictObject({ type: z.literal('select'), label: Text, value: Text, options: z.array(Option).min(1), call: Call }),
  z.strictObject({ type: z.literal('form'), fields: z.array(Field).min(1), submit: Text, call: Call }),
  z.strictObject({ type: z.literal('filter'), source: Name, fields: z.array(Text).min(1), label: Text })
] as const

type Collection = { source: string; label: string; muteWhen?: UiCondition }

export type UiCondition = z.infer<typeof Condition>
export type UiCall = z.infer<typeof Call>
export type UiSource = z.infer<typeof Source>
export type UiField = z.infer<typeof Field>
export type UiOption = z.infer<typeof Option>
export type UiNode =
  | z.infer<(typeof Leaf)[number]>
  | { type: 'stack' | 'row'; children: UiNode[] }
  | { type: 'card'; title?: string; children: UiNode[] }
  | ({ type: 'list'; children: UiNode[] } & Collection)
  | ({ type: 'table'; columns: { header: string; cell: UiNode }[] } & Collection)

const NODE_TYPES = ['stack', 'row', 'card', 'heading', 'text', 'counts', 'button', 'select', 'form', 'filter', 'list', 'table']

const Node: z.ZodType<UiNode> = z.lazy(() =>
  z.preprocess(
    // A bare string is a text node, which keeps lists and tables short.
    (node) => (typeof node === 'string' ? { type: 'text', text: node } : node),
    z.discriminatedUnion(
      'type',
      [
        ...Leaf,
        z.strictObject({ type: z.enum(['stack', 'row']), children: z.array(Node) }),
        z.strictObject({ type: z.literal('card'), title: Text.optional(), children: z.array(Node) }),
        z.strictObject({ type: z.literal('list'), source: Name, label: Text, children: z.array(Node).min(1), muteWhen: Condition.optional() }),
        z.strictObject({
          type: z.literal('table'),
          source: Name,
          label: Text,
          columns: z.array(z.strictObject({ header: z.string(), cell: Node })).min(1),
          muteWhen: Condition.optional()
        })
      ],
      { error: `a node is a string or an object with a "type": ${NODE_TYPES.join(', ')}` }
    )
  )
)

/** The interface of a declarative artifact: data that the host loads, and the nodes that the host draws. */
export const UiSpecSchema = z.strictObject({
  data: z.array(Source).default([]),
  view: z.array(Node).min(1)
})

export type UiSpec = z.infer<typeof UiSpecSchema>
