import { CircleAlert, CircleCheck, LoaderCircle, X } from 'lucide-react'
import { createContext, useContext, useId, useRef, useState, type ComponentProps, type FormEvent, type ReactNode } from 'react'
import { IconButton } from '@/components/shell/IconButton'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardTitle } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Textarea } from '@/components/ui/textarea'
import { messageOf, useArtifactData, type SourceState } from '@/hooks/use-artifact-data'
import { cn } from '@/lib/utils'
import { fillText, lookup, toText, type Scope } from '../../../../shared/artifact-template'
import type { UiCall, UiCondition, UiField, UiNode, UiOption } from '../../../../shared/artifact-ui'
import type { DeclarativeArtifactView } from '../../../../shared/artifacts'

type NodeOf<Type extends UiNode['type']> = Extract<UiNode, { type: Type }>
interface Notice {
  readonly tone: 'success' | 'error'
  readonly text: string
}

interface Host {
  readonly sources: Readonly<Record<string, SourceState>>
  readonly queries: Readonly<Record<string, { readonly text: string; readonly fields: readonly string[] }>>
  setQuery(source: string, text: string, fields: readonly string[]): void
  run(call: UiCall | undefined, scope: Scope): Promise<string | undefined>
  notify(notice: Notice | undefined): void
}

const HostContext = createContext<Host | null>(null)

function useHost(): Host {
  const host = useContext(HostContext)
  if (!host) throw new Error('A node renders only inside an artifact')
  return host
}

/** Draws a spec with the components of the app. The spec is data: no part of it is markup, a style or a script. */
export function DeclarativeArtifact({ view }: { view: DeclarativeArtifactView }) {
  const { sources, run } = useArtifactData(view)
  const [queries, setQueries] = useState<Host['queries']>({})
  const [notice, notify] = useState<Notice>()
  const loadErrors = new Set(view.ui.data.flatMap(({ id }) => sources[id]?.error ?? []))

  const host: Host = {
    sources,
    queries,
    setQuery: (source, text, fields) => setQueries((current) => ({ ...current, [source]: { text, fields } })),
    run,
    notify
  }

  return (
    <HostContext value={host}>
      <div className="flex h-full flex-col">
        <div className="selectable scroll-thin flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-5">
          <Nodes nodes={view.ui.view} scope={{}} />
        </div>
        {(loadErrors.size > 0 || notice) && (
          <div className="flex shrink-0 flex-col gap-2 border-t p-3">
            {[...loadErrors].map((error) => (
              <Message key={error} notice={{ tone: 'error', text: error }} />
            ))}
            {notice && <Message notice={notice} onDismiss={() => notify(undefined)} />}
          </div>
        )}
      </div>
    </HostContext>
  )
}

function Message({ notice: { tone, text }, onDismiss }: { notice: Notice; onDismiss?: () => void }) {
  const Icon = tone === 'error' ? CircleAlert : CircleCheck
  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      className={cn(
        'flex items-start gap-2 rounded-lg border px-3 py-2 text-[13px] leading-5',
        tone === 'error' ? 'border-destructive/35 bg-destructive/6' : 'border-success/40 bg-success/8'
      )}
    >
      <Icon className={cn('mt-[3px] size-3.5 shrink-0', tone === 'error' ? 'text-destructive' : 'text-success')} />
      <p className="selectable min-w-0 flex-1 [overflow-wrap:anywhere]">{text}</p>
      {onDismiss && (
        <IconButton label="Dismiss message" side="top" className="-my-1 -mr-2" onClick={onDismiss}>
          <X />
        </IconButton>
      )}
    </div>
  )
}

function Nodes({ nodes, scope }: { nodes: readonly UiNode[]; scope: Scope }): ReactNode {
  return nodes.map((node, index) => <NodeView key={index} node={node} scope={scope} />)
}

function NodeView({ node, scope }: { node: UiNode; scope: Scope }): ReactNode {
  switch (node.type) {
    case 'heading':
      return (
        <h3 data-grow className="text-lg leading-snug font-semibold tracking-tight [overflow-wrap:anywhere]">
          {fillText(node.text, scope)}
        </h3>
      )
    case 'text':
      return <TextNode node={node} scope={scope} />
    case 'stack':
      return (
        <div data-grow className="flex flex-col gap-0.5">
          <Nodes nodes={node.children} scope={scope} />
        </div>
      )
    case 'row':
      return (
        <div className="flex flex-wrap items-center gap-2 *:data-grow:min-w-0 *:data-grow:flex-1">
          <Nodes nodes={node.children} scope={scope} />
        </div>
      )
    case 'card':
      return (
        <Card>
          {node.title && <CardTitle>{fillText(node.title, scope)}</CardTitle>}
          <Nodes nodes={node.children} scope={scope} />
        </Card>
      )
    case 'counts':
      return <CountsNode node={node} />
    case 'button':
      return <ButtonNode node={node} scope={scope} />
    case 'select':
      return <SelectNode node={node} scope={scope} />
    case 'form':
      return <FormNode node={node} scope={scope} />
    case 'filter':
      return <FilterNode node={node} />
    case 'list':
      return <ListNode node={node} scope={scope} />
    case 'table':
      return <TableNode node={node} scope={scope} />
  }
}

function TextNode({ node, scope }: { node: NodeOf<'text'>; scope: Scope }) {
  const text = fillText(node.text, scope)
  if (text === '') return null
  if (node.style === 'badge') return <Badge>{text}</Badge>
  return (
    <p className={cn('text-[13px] leading-5 [overflow-wrap:anywhere]', node.style === 'strong' && 'font-semibold', node.style === 'muted' && 'text-muted-foreground')}>
      {text}
    </p>
  )
}

const matches = (row: unknown, { field, equals }: UiCondition) => lookup(row, field) === equals

function CountsNode({ node }: { node: NodeOf<'counts'> }) {
  const rows = useHost().sources[node.source]?.rows
  if (!rows) return null
  const text = node.parts
    .map(({ where, label, plural = label }) => {
      const count = where ? rows.filter((row) => matches(row, where)).length : rows.length
      return `${count} ${count === 1 ? label : plural}`
    })
    .join(' · ')
  return node.style === 'badge' ? <Badge>{text}</Badge> : <p className="text-[13px] leading-5 text-muted-foreground">{text}</p>
}

/** One call at a time. The control stays focusable while it works, so keyboard users keep their place. */
function useCall(show: (notice: Notice | undefined) => void) {
  const { run } = useHost()
  const running = useRef(false)
  const [busy, setBusy] = useState(false)

  const start = async (call: UiCall | undefined, scope: Scope): Promise<boolean> => {
    if (running.current) return false
    running.current = true
    setBusy(true)
    show(undefined)
    try {
      const success = await run(call, scope)
      if (success) show({ tone: 'success', text: success })
      return true
    } catch (error) {
      show({ tone: 'error', text: messageOf(error) })
      return false
    } finally {
      running.current = false
      setBusy(false)
    }
  }
  return { busy, start }
}

function BusyButton({ busy, children, className, ...props }: ComponentProps<typeof Button> & { busy: boolean }) {
  return (
    <Button aria-busy={busy} aria-disabled={busy} className={cn('text-[13px] aria-disabled:opacity-60', className)} {...props}>
      {busy && <LoaderCircle className="size-3.5 animate-spin" />}
      {children}
    </Button>
  )
}

function ButtonNode({ node, scope }: { node: NodeOf<'button'>; scope: Scope }) {
  const { busy, start } = useCall(useHost().notify)
  return (
    <BusyButton busy={busy} variant={node.call ? 'outline' : 'ghost'} onClick={() => void start(node.call, scope)}>
      {fillText(node.label, scope)}
    </BusyButton>
  )
}

const valueOf = (options: readonly UiOption[], chosen: string) => options.find((option) => String(option.value) === chosen)?.value

function Options({ options }: { options: readonly UiOption[] }) {
  return (
    <SelectContent>
      {options.map(({ value, label }) => (
        <SelectItem key={String(value)} value={String(value)}>
          {label}
        </SelectItem>
      ))}
    </SelectContent>
  )
}

function SelectNode({ node, scope }: { node: NodeOf<'select'>; scope: Scope }) {
  const { busy, start } = useCall(useHost().notify)
  const [open, setOpen] = useState(false)
  const [picked, setPicked] = useState<string>()

  const pick = async (chosen: string) => {
    setPicked(chosen)
    await start(node.call, { ...scope, value: valueOf(node.options, chosen) })
    setPicked(undefined)
  }

  return (
    <Select value={picked ?? fillText(node.value, scope)} onValueChange={(chosen) => void pick(chosen)} open={open && !busy} onOpenChange={setOpen}>
      <SelectTrigger
        aria-label={fillText(node.label, scope)}
        aria-busy={busy}
        aria-disabled={busy}
        icon={busy ? <LoaderCircle className="animate-spin" /> : undefined}
        className="h-7"
      >
        <SelectValue />
      </SelectTrigger>
      <Options options={node.options} />
    </Select>
  )
}

const emptyValue = (field: UiField) => (field.type === 'checkbox' ? false : '')

function FormNode({ node, scope }: { node: NodeOf<'form'>; scope: Scope }) {
  const [values, setValues] = useState<Readonly<Record<string, string | boolean>>>({})
  const [notice, setNotice] = useState<Notice>()
  const { busy, start } = useCall(setNotice)

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    const form = Object.fromEntries(
      node.fields.map((field) => {
        const value = values[field.name] ?? emptyValue(field)
        if (value === '' && field.type !== 'checkbox' && !field.required) return [field.name, undefined]
        return [field.name, field.type === 'select' ? valueOf(field.options, String(value)) : value]
      })
    )
    if (await start(node.call, { ...scope, form })) setValues({})
  }

  return (
    <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-3">
      {node.fields.map((field) => (
        <Field
          key={field.name}
          field={field}
          value={values[field.name] ?? emptyValue(field)}
          onChange={(value) => setValues((current) => ({ ...current, [field.name]: value }))}
        />
      ))}
      <BusyButton type="submit" busy={busy} className="self-start">
        {node.submit}
      </BusyButton>
      {notice && <Message notice={notice} />}
    </form>
  )
}

function Field({ field, value, onChange }: { field: UiField; value: string | boolean; onChange: (value: string | boolean) => void }) {
  const id = useId()
  if (field.type === 'checkbox') {
    return (
      <div className="flex items-center gap-2">
        <Checkbox id={id} checked={value === true} onCheckedChange={(checked) => onChange(checked === true)} />
        <Label htmlFor={id} className="font-normal">
          {field.label}
        </Label>
      </div>
    )
  }
  const text = String(value)
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{field.label}</Label>
      {field.type === 'select' ? (
        <Select value={text} onValueChange={onChange} required={field.required} name={field.name}>
          <SelectTrigger id={id} className="w-full">
            <SelectValue placeholder="Choose" />
          </SelectTrigger>
          <Options options={field.options} />
        </Select>
      ) : field.type === 'textarea' ? (
        <Textarea id={id} rows={3} value={text} required={field.required} placeholder={field.placeholder} onChange={(event) => onChange(event.target.value)} />
      ) : (
        <Input id={id} value={text} required={field.required} placeholder={field.placeholder} onChange={(event) => onChange(event.target.value)} />
      )}
    </div>
  )
}

function FilterNode({ node }: { node: NodeOf<'filter'> }) {
  const { queries, setQuery } = useHost()
  return (
    <Input
      data-grow
      type="search"
      aria-label={node.label}
      placeholder={node.label}
      value={queries[node.source]?.text ?? ''}
      onChange={(event) => setQuery(node.source, event.target.value, node.fields)}
    />
  )
}

function useRows(source: string): { rows: readonly unknown[]; empty: string | undefined } {
  const { sources, queries } = useHost()
  const { rows: all, error } = sources[source] ?? {}
  const query = queries[source]
  const text = query?.text.trim().toLowerCase() ?? ''
  const rows = (all ?? []).filter((row) => text === '' || query.fields.some((field) => toText(lookup(row, field)).toLowerCase().includes(text)))
  if (rows.length > 0) return { rows, empty: undefined }
  if (all === undefined) return { rows, empty: error === undefined ? 'Loading' : 'Not loaded' }
  return { rows, empty: all.length === 0 ? 'Nothing here yet' : 'No matches' }
}

function rowKey(row: unknown, index: number): string {
  const id = lookup(row, 'id')
  return typeof id === 'string' || typeof id === 'number' ? `id-${id}` : `index-${index}`
}

function Empty({ children }: { children: string }) {
  return <p className="py-6 text-center text-[13px] text-muted-foreground">{children}</p>
}

function ListNode({ node, scope }: { node: NodeOf<'list'>; scope: Scope }) {
  const { rows, empty } = useRows(node.source)
  if (empty) return <Empty>{empty}</Empty>
  return (
    <ul aria-label={node.label} className="flex flex-col divide-y">
      {rows.map((item, index) => (
        <li key={rowKey(item, index)} className={cn('flex flex-col gap-0.5 py-2.5', node.muteWhen && matches(item, node.muteWhen) && 'text-muted-foreground')}>
          <Nodes nodes={node.children} scope={{ ...scope, item }} />
        </li>
      ))}
    </ul>
  )
}

function TableNode({ node, scope }: { node: NodeOf<'table'>; scope: Scope }) {
  const { rows, empty } = useRows(node.source)
  return (
    <div>
      <Table aria-label={node.label}>
        <TableHeader>
          <TableRow>
            {node.columns.map(({ header }, index) => (
              <TableHead key={index}>{header}</TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((item, index) => (
            <TableRow key={rowKey(item, index)} className={cn(node.muteWhen && matches(item, node.muteWhen) && 'text-muted-foreground')}>
              {node.columns.map(({ cell }, column) => (
                <TableCell key={column}>
                  <NodeView node={cell} scope={{ ...scope, item }} />
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {empty && <Empty>{empty}</Empty>}
    </div>
  )
}
