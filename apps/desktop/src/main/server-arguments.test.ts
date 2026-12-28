import { describe, expect, it } from 'vitest'
import { argumentProblem } from './server-arguments'

const note = {
  type: 'object',
  properties: { title: { type: 'string', minLength: 1 }, tags: { type: 'array', items: { $ref: '#/$defs/tag' } } },
  required: ['title'],
  additionalProperties: false,
  $defs: { tag: { enum: ['home', 'work'] } }
}

describe('argumentProblem', () => {
  it.each([
    ['the smallest arguments', note, { title: 'a' }],
    ['a reference inside the schema', note, { title: 'a', tags: ['home', 'work'] }],
    ['any object for a schema without properties', { type: 'object' }, { a: [1] }]
  ])('accepts %s, each time', (_, schema, args) => {
    expect(argumentProblem('add', schema, args)).toBeUndefined()
    expect(argumentProblem('add', schema, args)).toBeUndefined()
  })

  it.each([
    ['a missing property', {}, 'required property "title"'],
    ['a wrong type', { title: 1 }, '#/title: Instance type "number" is invalid. Expected "string".'],
    ['an unknown property', { title: 'a', done: true }, '#/done: '],
    ['a wrong item', { title: 'a', tags: ['home', 'car'] }, '#/tags/1: '],
    ['a list', [], 'Instance type "array" is invalid. Expected "object".']
  ])('refuses %s and says where it is', (_, args, problem) => {
    expect(argumentProblem('add', note, args)).toMatch(/^The arguments do not match the input schema of the tool add\. /)
    expect(argumentProblem('add', note, args)).toContain(problem)
  })

  it.each([
    ['leads nowhere', { type: 'object', properties: { a: { $ref: '#/$defs/gone' } } }, 'Unresolved $ref "#/$defs/gone"'],
    ['leads to itself', { type: 'object', properties: { a: { $ref: '#/properties/a' } } }, 'Maximum call stack size exceeded']
  ])('refuses the call when a reference %s', (_, schema, problem) => {
    expect(argumentProblem('add', schema, { a: 1 })).toMatch(/^The app cannot check the arguments against the input schema of the tool add\. /)
    expect(argumentProblem('add', schema, { a: 1 })).toContain(problem)
  })
})
