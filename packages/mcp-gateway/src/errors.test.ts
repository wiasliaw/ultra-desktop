import { OAuthError, ProtocolError, SdkErrorCode, SdkHttpError } from '@modelcontextprotocol/client'
import { expect, it } from 'vitest'
import { describe, GatewayFailure } from './errors.ts'

const text = 'server text with a secret'

it.each([
  [new OAuthError('invalid_grant', text), 'OAuth error invalid_grant'],
  [new OAuthError(text, text), 'OAuth error'],
  [new SdkHttpError(SdkErrorCode.ClientHttpNotImplemented, text, { status: 500, text }), 'HTTP 500'],
  [new ProtocolError(-32603, text), 'MCP error -32603'],
  [new SyntaxError(text), 'SyntaxError'],
  [Object.assign(new Error(text), { code: text }), 'Error'],
  [new TypeError(text, { cause: Object.assign(new Error(text), { code: 'ECONNREFUSED' }) }), 'ECONNREFUSED'],
  [text, 'unknown error'],
  [new GatewayFailure('written by the gateway'), 'written by the gateway']
])('describe(%o) repeats no text that comes from outside', (error, expected) => {
  expect(describe(error)).toBe(expected)
})
