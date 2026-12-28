import { dereference, Validator, type Schema } from '@cfworker/json-schema'

/**
 * Why no call of the tool could use its schema, or undefined. The app checks only the form of a schema when the agent
 * stores it. The validator reads a reference or a pattern first when an argument reaches it, and fails there.
 */
export function schemaProblem(tool: string, inputSchema: unknown): string | undefined {
  try {
    const known = dereference(inputSchema as Schema)
    const targetOf = ({ $ref, __absolute_ref__ }: Schema) => {
      const target = known[__absolute_ref__ ?? $ref!]
      if (target === undefined) throw new Error(`The $ref "${$ref}" leads nowhere.`)
      return target
    }
    for (const schema of Object.values(known)) {
      if (typeof schema === 'boolean') continue
      const passed = new Set<Schema>()
      for (let next: Schema | boolean = schema; typeof next === 'object' && next.$ref !== undefined; next = targetOf(next)) {
        if (passed.has(next)) throw new Error(`The $ref "${next.$ref}" leads back to itself.`)
        passed.add(next)
      }
      // The validator uses this flag too.
      for (const pattern of [schema.pattern ?? '', ...Object.keys(schema.patternProperties ?? {})]) new RegExp(pattern, 'u')
    }
    return undefined
  } catch (error) {
    return `The app cannot use the input schema of the tool ${tool}. ${error instanceof Error ? error.message : String(error)}`
  }
}

/**
 * Why the arguments of a call do not match the schema of the tool, or undefined
 * when they match. Runs in the page of a server and never in the main process:
 * the agent wrote the schema, and a `pattern` in it can run without end. The
 * validator generates no code.
 */
export function argumentProblem(tool: string, inputSchema: unknown, args: unknown): string | undefined {
  try {
    const { valid, errors } = new Validator(inputSchema as Schema, '2020-12').validate(args)
    if (valid) return undefined
    return `The arguments do not match the input schema of the tool ${tool}. ${errors.map(({ instanceLocation, error }) => `${instanceLocation}: ${error}`).join(' ')}`
  } catch (error) {
    // For example a schema whose parts call each other without end.
    return `The app cannot check the arguments against the input schema of the tool ${tool}. ${error instanceof Error ? error.message : String(error)}`
  }
}
