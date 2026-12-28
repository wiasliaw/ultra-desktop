import { Validator, type Schema } from '@cfworker/json-schema'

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
    // For example a $ref that leads nowhere, or to itself.
    return `The app cannot check the arguments against the input schema of the tool ${tool}. ${error instanceof Error ? error.message : String(error)}`
  }
}
