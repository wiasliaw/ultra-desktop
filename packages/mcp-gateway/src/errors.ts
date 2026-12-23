import { OAuthError, OAuthErrorCode, ProtocolError, SdkError, SdkHttpError } from '@modelcontextprotocol/client'

const OAUTH_ERROR_CODES = new Set<string>(Object.values(OAuthErrorCode))

export class GatewayFailure extends Error {
  override name = 'GatewayFailure'
}

// A network error can quote a response body that holds a token, so only the messages of
// GatewayFailure, which this package writes, are repeated.
export function describe(error: unknown): string {
  if (error instanceof GatewayFailure) return error.message
  if (error instanceof OAuthError) {
    return OAUTH_ERROR_CODES.has(error.code) ? `OAuth error ${error.code}` : 'OAuth error'
  }
  if (error instanceof SdkHttpError) return `HTTP ${error.status}`
  if (error instanceof SdkError) return error.code
  if (error instanceof ProtocolError) return `MCP error ${error.code}`
  if (!(error instanceof Error)) return 'unknown error'
  return systemCode(error) ?? systemCode(error.cause) ?? error.name
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function systemCode(error: unknown): string | undefined {
  if (!(error instanceof Error) || !('code' in error)) return undefined
  return typeof error.code === 'string' && /^[A-Z_]+$/.test(error.code) ? error.code : undefined
}
