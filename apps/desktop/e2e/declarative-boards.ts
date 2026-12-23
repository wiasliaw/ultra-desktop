/** The declarative artifacts that the fake agent builds in the specs and screenshots: the specs that a careful agent would write. */
export const NOTES_UI_BOARD = {
  title: 'Notes board',
  tools: [
    { connector: 'notes', tool: 'list_notes' },
    { connector: 'notes', tool: 'create_note' }
  ],
  ui: {
    data: [{ id: 'notes', connector: 'notes', tool: 'list_notes', path: 'notes', sort: { by: 'id', direction: 'desc' } }],
    view: [
      {
        type: 'row',
        children: [
          { type: 'heading', text: 'Notes' },
          { type: 'counts', source: 'notes', parts: [{ label: 'note', plural: 'notes' }], style: 'badge' },
          { type: 'button', label: 'Refresh' }
        ]
      },
      {
        type: 'card',
        title: 'New note',
        children: [
          {
            type: 'form',
            fields: [
              { type: 'text', name: 'title', label: 'Title', required: true, placeholder: 'What is it about?' },
              { type: 'textarea', name: 'body', label: 'Details', placeholder: 'Optional' }
            ],
            submit: 'Add note',
            call: {
              connector: 'notes',
              tool: 'create_note',
              args: { title: '{{form.title}}', body: '{{form.body}}' },
              success: 'Added “{{result.title}}” as note #{{result.id}}.'
            }
          }
        ]
      },
      {
        type: 'list',
        source: 'notes',
        label: 'Notes',
        children: [
          { type: 'text', text: '{{item.title}}', style: 'strong' },
          { type: 'text', text: '{{item.body}}', style: 'muted' }
        ]
      }
    ]
  }
}

export const TASKS_UI_BOARD = {
  title: 'Task triage',
  tools: [
    { connector: 'tasks', tool: 'list_tasks' },
    { connector: 'tasks', tool: 'update_task' }
  ],
  ui: {
    data: [{ id: 'tasks', connector: 'tasks', tool: 'list_tasks', path: 'tasks' }],
    view: [
      { type: 'heading', text: 'Tasks' },
      {
        type: 'counts',
        source: 'tasks',
        parts: [
          { label: 'open', where: { field: 'status', equals: 'open' } },
          { label: 'done', where: { field: 'status', equals: 'done' } }
        ]
      },
      { type: 'filter', source: 'tasks', fields: ['title', 'owner'], label: 'Filter by title or owner' },
      {
        type: 'table',
        source: 'tasks',
        label: 'Tasks',
        muteWhen: { field: 'status', equals: 'done' },
        columns: [
          { header: 'Title', cell: '{{item.title}}' },
          { header: 'Owner', cell: '{{item.owner}}' },
          {
            header: 'Status',
            cell: {
              type: 'select',
              label: 'Status of {{item.title}}',
              value: '{{item.status}}',
              options: [
                { value: 'open', label: 'Open' },
                { value: 'done', label: 'Done' }
              ],
              call: { connector: 'tasks', tool: 'update_task', args: { id: '{{item.id}}', status: '{{value}}' } }
            }
          }
        ]
      }
    ]
  }
}
