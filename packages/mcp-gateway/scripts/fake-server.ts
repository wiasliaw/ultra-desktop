import { parseArgs } from 'node:util'
import { startFakeMcpServer } from '../src/testing/index.ts'

const { values } = parseArgs({
  options: {
    name: { type: 'string', default: 'fake-notes' },
    port: { type: 'string' }
  }
})

const notes: { id: number; title: string; body?: string }[] = []

const server = await startFakeMcpServer({
  name: values.name,
  port: values.port === undefined ? undefined : Number(values.port),
  tools: [
    {
      name: 'list_notes',
      description: 'List all notes.',
      inputSchema: { type: 'object', properties: {} },
      readOnly: true,
      handler: () => {
        console.log(`${values.name}: list_notes`)
        return notes
      }
    },
    {
      name: 'create_note',
      description: 'Create a note.',
      inputSchema: {
        type: 'object',
        properties: { title: { type: 'string' }, body: { type: 'string' } },
        required: ['title']
      },
      readOnly: false,
      handler: ({ title, body }) => {
        console.log(`${values.name}: create_note ${JSON.stringify({ title, body })}`)
        if (typeof title !== 'string') throw new Error('title must be a string')
        const note = { id: notes.length + 1, title, ...(typeof body === 'string' && { body }) }
        notes.push(note)
        return note
      }
    }
  ]
})

console.log(`${values.name}: ${server.mcpUrl}`)
