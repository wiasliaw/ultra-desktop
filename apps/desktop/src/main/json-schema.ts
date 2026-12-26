import { Ajv2020 } from 'ajv/dist/2020.js'

// The Claude API and MCP both read the schema of a tool as this draft.
const DRAFT = 'https://json-schema.org/draft/2020-12/schema'

// Checks a schema against the schema of the draft. It never compiles the given
// schema, because that generates code from it.
const ajv = new Ajv2020({ strict: false, validateFormats: false })

/** Why the value is not a JSON Schema, or undefined when it is one. */
export function jsonSchemaProblem(schema: unknown): string | undefined {
  const validate = ajv.getSchema(DRAFT)!
  try {
    if (validate(schema)) return undefined
  } catch (error) {
    if (error instanceof RangeError) return 'is nested too deeply'
    throw error
  }
  const [{ instancePath, message, params }] = validate.errors!
  const allowed = Array.isArray(params.allowedValues) ? `: ${params.allowedValues.join(', ')}` : ''
  return `${instancePath} ${message}${allowed}`.trim()
}
