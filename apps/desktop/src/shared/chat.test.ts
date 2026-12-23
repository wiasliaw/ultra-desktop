import { expect, it } from 'vitest'
import { emptyChat, reduceChat, type ChatEvent } from './chat'

function play(events: ChatEvent[]) {
  return events.reduce(reduceChat, emptyChat)
}

it('merges streamed text into one assistant item until another item arrives', () => {
  const state = play([
    { type: 'item', item: { kind: 'user', id: 'u1', text: 'hi' } },
    { type: 'text', id: 'a1', text: 'Hel' },
    { type: 'text', id: 'a1', text: 'lo' },
    { type: 'item', item: { kind: 'tool', id: 't1', serverName: 'Notes', tool: 'list_notes', args: {}, status: 'running' } },
    { type: 'text', id: 'a2', text: 'Done' }
  ])
  expect(state.items.map((item) => (item.kind === 'assistant' ? item.text : item.kind))).toEqual(['user', 'Hello', 'tool', 'Done'])
})

it('updates the status of one tool call and leaves the others', () => {
  const state = play([
    { type: 'item', item: { kind: 'tool', id: 't1', serverName: 'Notes', tool: 'create_note', args: {}, status: 'awaiting-approval' } },
    { type: 'item', item: { kind: 'tool', id: 't2', serverName: 'Notes', tool: 'list_notes', args: {}, status: 'running' } },
    { type: 'tool-status', id: 't1', status: 'denied', message: 'Denied by you' }
  ])
  expect(state.items).toMatchObject([
    { id: 't1', status: 'denied', message: 'Denied by you' },
    { id: 't2', status: 'running' }
  ])
})

it('clears the thinking flag when output arrives and when the turn ends', () => {
  expect(play([{ type: 'thinking' }]).thinking).toBe(true)
  expect(play([{ type: 'thinking' }, { type: 'text', id: 'a1', text: 'x' }]).thinking).toBe(false)
  expect(play([{ type: 'thinking' }, { type: 'status', status: 'idle' }]).thinking).toBe(false)
})

it('reset returns the empty chat', () => {
  expect(play([{ type: 'connectors-changed' }, { type: 'item', item: { kind: 'error', id: 'e1', message: 'x' } }, { type: 'reset' }])).toEqual(emptyChat)
})
