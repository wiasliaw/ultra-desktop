import { describe, expect, it } from 'vitest'
import { UiSpecSchema } from '../shared/artifact-ui'
import { checkUi, UI_DESCRIPTION } from './artifact-ui'

const listTasks = { connector: 'tasks', tool: 'list_tasks' }
const updateTask = { connector: 'tasks', tool: 'update_task' }
const source = { id: 'tasks', ...listTasks }

function problemsOf(raw: unknown, declared = [listTasks, updateTask]): string[] {
  const parsed = UiSpecSchema.safeParse(raw)
  return parsed.success ? checkUi(parsed.data, declared) : parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`)
}

describe('the instruction that the agent reads', () => {
  it('shows an example that the app accepts', () => {
    const example: unknown = JSON.parse(UI_DESCRIPTION.slice(UI_DESCRIPTION.indexOf('EXAMPLE: ') + 'EXAMPLE: '.length))
    expect(
      problemsOf(example, [
        { connector: 'crm', tool: 'list_people' },
        { connector: 'crm', tool: 'archive_person' }
      ])
    ).toEqual([])
  })
})

describe('a spec with a mistake', () => {
  const table = (cell: unknown) => ({ data: [source], view: [{ type: 'table', source: 'tasks', label: 'Tasks', columns: [{ header: 'A', cell }] }] })
  const form = (args: Record<string, unknown>, success?: string) => ({
    data: [source],
    view: [{ type: 'form', fields: [{ type: 'text', name: 'title', label: 'Title' }], submit: 'Go', call: { ...updateTask, args, success } }]
  })

  it.each<[string, unknown, string]>([
    ['an unknown node type', { view: [{ type: 'chart' }] }, 'view.0.type: a node is a string or an object with a "type": stack, row,'],
    ['an unknown node type deep in a table', table({ type: 'link', href: 'x' }), 'view.0.columns.0.cell.type: a node is a string or an object'],
    ['an unknown property', { view: [{ type: 'heading', text: 'x', onClick: 'y' }] }, 'view.0: Unrecognized key: "onClick"'],
    ['an unknown field type', { view: [{ type: 'form', fields: [{ type: 'date', name: 'd', label: 'D' }], submit: 'Go', call: updateTask }] }, 'view.0.fields.0.type: a field needs a "type"'],
    ['a source that does not exist', { data: [source], view: [{ type: 'list', source: 'task', label: 'x', children: ['x'] }] }, 'view.0.source: "task" is not a data source. Sources: tasks.'],
    ['a form field that does not exist', form({ title: '{{form.titel}}' }), 'view.0.call.args: the form has no field "titel". Its fields: title.'],
    ['an item outside a list', { data: [source], view: ['{{item.title}}'] }, 'view.0: {{item.title}} has no value here. Templates do not work here.'],
    ['an expression in a template', table('{{item.title | upper}}'), 'view.0.columns.0.cell: {{item.title | upper}} must be a path'],
    ['a result in the args', form({ id: '{{result.id}}' }), 'view.0.call.args: {{result.id}} has no value here. Use {{form}}.'],
    ['a source that is defined twice', { data: [source, source], view: ['x'] }, 'data.1.id: "tasks" is used twice.']
  ])('names the place and the fix for %s', (_, raw, problem) => {
    expect(problemsOf(raw).join('\n')).toContain(problem)
  })

  it('names a tool that is called but not declared, and a tool that is declared but never called', () => {
    expect(problemsOf(form({}), [listTasks])).toEqual(['view.0.call: tasks/update_task is not in "tools". Add it to "tools" or call a declared tool.'])
    expect(problemsOf({ data: [source], view: ['x'] })).toEqual(['tools: the ui never calls tasks/update_task. Remove it from "tools".'])
  })
})
