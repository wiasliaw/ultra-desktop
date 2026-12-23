import { describe, expect, it } from 'vitest'
import { fillArgs, fillText, lookup } from './artifact-template'

const scope = { item: { id: 7, title: 'Venue', owner: { name: 'Mika' }, tags: ['a'] }, value: false, form: { body: undefined } }

describe('fillText', () => {
  it('fills paths and leaves out values that do not exist', () => {
    expect(fillText('{{item.title}} by {{ item.owner.name }}, {{item.missing.deep}}{{value}}', scope)).toBe('Venue by Mika, false')
  })

  it('never reads what an object inherits', () => {
    expect(lookup(scope, 'item.constructor.name')).toBeUndefined()
    expect(lookup(scope, 'item.__proto__')).toBeUndefined()
  })
})

describe('fillArgs', () => {
  it('keeps the type of a value that is the whole argument, at any depth', () => {
    expect(fillArgs({ id: '{{item.id}}', done: '{{value}}', nested: { tags: '{{item.tags}}', list: ['{{item.id}}'] }, limit: 5 }, scope)).toEqual({
      id: 7,
      done: false,
      nested: { tags: ['a'], list: [7] },
      limit: 5
    })
  })

  it('makes a string of a template with other text, and drops an argument without a value', () => {
    expect(fillArgs({ name: '#{{item.id}}', pair: '{{item.id}}{{item.id}}', body: '{{form.body}}' }, scope)).toEqual({ name: '#7', pair: '77' })
  })
})
