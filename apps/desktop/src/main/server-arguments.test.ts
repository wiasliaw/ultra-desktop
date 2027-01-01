import { describe, expect, it } from 'vitest'
import { argumentProblem, schemaProblem } from './server-arguments'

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

  it('refuses the call when the parts of the schema call each other without end', () => {
    const schema = { type: 'object', properties: { a: { allOf: [{ $ref: '#/properties/a' }] } } }
    expect(argumentProblem('add', schema, { a: 1 })).toMatch(/^The app cannot check the arguments against the input schema of the tool add\. Maximum call stack size exceeded/)
  })
})

describe('schemaProblem', () => {
  const tree = { type: 'object', properties: { children: { type: 'array', items: { $ref: '#' } } } }
  it.each<[string, unknown]>([
    ['a reference inside the schema', note],
    ['a schema that holds itself', tree],
    ['a chain of references', { type: 'object', properties: { a: { $ref: '#/$defs/b' } }, $defs: { b: { $ref: '#/$defs/c' }, c: true } }],
    ['a reference to a name', { type: 'object', properties: { a: { $ref: '#tag' } }, $defs: { tag: { $anchor: 'tag', type: 'string' } } }],
    ['patterns', { type: 'object', properties: { a: { pattern: '^\\p{L}+$' } }, patternProperties: { '^x-': { type: 'string' } } }],
    ['an argument with the name pattern', { type: 'object', properties: { pattern: { type: 'string' }, $ref: { type: 'string' } } }],
    ['a value that looks like a schema', { type: 'object', properties: { a: { const: { $ref: '#/gone', pattern: '(' }, default: { pattern: '(' } } } }]
  ])('accepts %s', (_, schema) => {
    expect(schemaProblem('add', schema)).toBeUndefined()
    expect(schemaProblem('add', schema)).toBeUndefined()
    // The check leaves nothing behind that changes the check of the arguments.
    expect(argumentProblem('add', schema, {})).toBe(argumentProblem('add', structuredClone(schema), {}))
  })

  it.each<[string, Record<string, unknown>, string]>([
    ['a pattern that is wrong', { properties: { a: { pattern: '(' } } }, 'Invalid regular expression: /(/u'],
    ['a pattern that is wrong only with the u flag', { properties: { a: { pattern: '\\@' } } }, 'Invalid regular expression: /\\@/u'],
    ['a wrong pattern for names', { patternProperties: { '(': {} } }, 'Invalid regular expression: /(/u'],
    ['a wrong pattern that no argument reaches yet', { $defs: { b: { items: { pattern: '(' } } } }, 'Invalid regular expression: /(/u'],
    ['a reference that leads nowhere', { properties: { a: { $ref: '#/$defs/gone' } } }, 'The $ref "#/$defs/gone" leads nowhere.'],
    ['a reference to another document', { properties: { a: { $ref: 'https://x.invalid/schema' } } }, 'The $ref "https://x.invalid/schema" leads nowhere.'],
    ['a reference to a name of each object', { properties: { a: { $ref: 'constructor' } } }, 'The $ref "constructor" leads nowhere.'],
    ['a reference to itself', { properties: { a: { $ref: '#/properties/a' } } }, 'The $ref "#/properties/a" leads back to itself.'],
    ['two references to each other', { $defs: { a: { $ref: '#/$defs/b' }, b: { $ref: '#/$defs/a' } } }, 'leads back to itself.']
  ])('refuses %s and names the tool', (_, schema, problem) => {
    expect(schemaProblem('add', { type: 'object', ...schema })).toMatch(/^The app cannot use the input schema of the tool add\. /)
    expect(schemaProblem('add', { type: 'object', ...schema })).toContain(problem)
  })
})
