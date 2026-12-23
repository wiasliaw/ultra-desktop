import { placeholders } from '../shared/artifact-template'
import type { UiCall, UiNode, UiSpec } from '../shared/artifact-ui'
import { toolKey, type ToolRef } from './artifact-store'

export const UI_DESCRIPTION = `The artifact as JSON. The app draws it with its own components in a side panel about 480px wide, runs every call, and shows progress and errors. There is no HTML, CSS or script. Shape: { "data": [source], "view": [node] }.

SOURCE: a list that the app loads when the artifact opens and after every successful call.
{ "id": "tasks", "connector": "tasks", "tool": "list_tasks", "args": {}, "path": "tasks", "sort": { "by": "id", "direction": "desc" } }
"path" says where the array is in the tool result; leave it out when the result is the array itself. "args" and "sort" are optional. Use only tools that read.

NODES, drawn from top to bottom. A bare string is short for a text node.
- heading { text }
- text { text, style?: "strong" | "muted" | "badge" }: hidden while its text is empty.
- row { children }, stack { children }, card { title?, children }: layout. In a row, a heading, stack or filter takes the free width.
- list { source, label, children, muteWhen? }: draws children once per item.
- table { source, label, columns: [{ header, cell: node }], muteWhen? }: one row per item.
- counts { source, parts: [{ label, plural?, where? }], style?: "badge" }: one line such as "3 open · 2 done". "plural" replaces the label when the number is not 1. It counts all items, also those that a filter hides.
- filter { source, fields: [item field names], label }: a text box that filters the lists and tables of the source while the user types.
- button { label, call? }: without a call it loads the data again.
- select { label, value, options: [{ value, label }], call }: shows the option that equals value and runs the call when the user picks another one.
- form { fields, submit, call }: "submit" is the button label. The form clears after a successful call. Fields: { type: "text" | "textarea", name, label, required?, placeholder? }, { type: "select", name, label, options, required? }, { type: "checkbox", name, label }, which always sends true or false.
"where" and "muteWhen" are { field, equals }. "equals" and an option "value" can be a string, a number or a boolean, and must match the type in the data. "muteWhen" greys out the items that match. The "label" of a list, table, filter or select names it for screen readers.

CALL: { connector, tool, args, success? }. "success" is the message to show when the call worked.

TEMPLATES: {{path}}, with dots for nested fields, and nothing but a path. {{item.x}} works in every text inside a list or table, {{form.name}} in the call of a form, {{value}} in the call of a select, {{result.x}} in "success". An arg that is one template keeps its type: "{{item.id}}" stays a number. An empty optional field is left out of the args.

EXAMPLE: { "data": [{ "id": "people", "connector": "crm", "tool": "list_people", "path": "people" }], "view": [{ "type": "heading", "text": "People" }, { "type": "list", "source": "people", "label": "People", "children": [{ "type": "row", "children": [{ "type": "stack", "children": ["{{item.name}}", { "type": "text", "text": "{{item.email}}", "style": "muted" }] }, { "type": "button", "label": "Archive", "call": { "connector": "crm", "tool": "archive_person", "args": { "id": "{{item.id}}" }, "success": "Archived {{item.name}}." } }] }] }] }`

/** The template roots that a place offers, with the known fields of each. `undefined` means that the shape is unknown. */
type Roots = Readonly<Record<string, readonly string[] | undefined>>

const TEMPLATE_PATH = /^[\w-]+(\.[\w-]+)*$/

/** What the schema cannot say: every name in the spec must lead somewhere. Each problem tells the agent what to fix. */
export function checkUi(ui: UiSpec, declared: readonly ToolRef[]): string[] {
  const problems: string[] = []
  const sources = ui.data.map((source) => source.id)
  const used = new Set<string>()

  const checkTool = (place: string, { connector, tool }: ToolRef) => {
    used.add(toolKey({ connector, tool }))
    if (!declared.some((ref) => toolKey(ref) === toolKey({ connector, tool }))) {
      problems.push(`${place}: ${connector}/${tool} is not in "tools". Add it to "tools" or call a declared tool.`)
    }
  }

  const checkTemplates = (place: string, value: unknown, roots: Roots) => {
    for (const path of placeholders(value)) {
      const [root, field] = path.split('.')
      const known = Object.keys(roots)
      if (!TEMPLATE_PATH.test(path)) problems.push(`${place}: {{${path}}} must be a path such as {{item.title}}.`)
      else if (!known.includes(root)) {
        problems.push(`${place}: {{${path}}} has no value here. ${known.length === 0 ? 'Templates do not work here.' : `Use ${known.map((name) => `{{${name}}}`).join(', ')}.`}`)
      } else if (roots[root] && !roots[root].includes(field)) {
        problems.push(`${place}: the form has no field "${field}". Its fields: ${roots[root].join(', ')}.`)
      }
    }
  }

  const checkSource = (place: string, source: string) => {
    if (!sources.includes(source)) problems.push(`${place}: "${source}" is not a data source. Sources: ${sources.join(', ') || 'none'}.`)
  }

  const checkCall = (place: string, call: UiCall, roots: Roots) => {
    checkTool(`${place}.call`, call)
    checkTemplates(`${place}.call.args`, call.args, roots)
    checkTemplates(`${place}.call.success`, call.success, { ...roots, result: undefined })
  }

  const visit = (place: string, node: UiNode, roots: Roots): void => {
    const visitAll = (nodes: readonly UiNode[], inner: Roots) => nodes.forEach((child, index) => visit(`${place}.children.${index}`, child, inner))
    switch (node.type) {
      case 'heading':
      case 'text':
        return checkTemplates(place, node.text, roots)
      case 'stack':
      case 'row':
        return visitAll(node.children, roots)
      case 'card':
        checkTemplates(`${place}.title`, node.title, roots)
        return visitAll(node.children, roots)
      case 'counts':
      case 'filter':
        return checkSource(`${place}.source`, node.source)
      case 'button':
        checkTemplates(`${place}.label`, node.label, roots)
        return node.call && checkCall(place, node.call, roots)
      case 'select':
        checkTemplates(`${place}.label`, node.label, roots)
        checkTemplates(`${place}.value`, node.value, roots)
        return checkCall(place, node.call, { ...roots, value: undefined })
      case 'form':
        return checkCall(place, node.call, { ...roots, form: node.fields.map((field) => field.name) })
      case 'list':
        checkSource(`${place}.source`, node.source)
        return visitAll(node.children, { ...roots, item: undefined })
      case 'table':
        checkSource(`${place}.source`, node.source)
        return node.columns.forEach((column, index) => visit(`${place}.columns.${index}.cell`, column.cell, { ...roots, item: undefined }))
    }
  }

  ui.data.forEach((source, index) => {
    if (sources.indexOf(source.id) !== index) problems.push(`data.${index}.id: "${source.id}" is used twice.`)
    checkTool(`data.${index}`, source)
    checkTemplates(`data.${index}.args`, source.args, {})
  })
  ui.view.forEach((node, index) => visit(`view.${index}`, node, {}))
  for (const ref of declared) {
    if (!used.has(toolKey(ref))) problems.push(`tools: the ui never calls ${ref.connector}/${ref.tool}. Remove it from "tools".`)
  }
  return problems
}
