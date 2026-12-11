export type ClaudeStatus = 'not-installed' | 'logged-out' | 'ready'

export interface UltraApi {
  checkClaudeStatus(): Promise<ClaudeStatus>
  copyText(text: string): Promise<void>
}

export const IpcChannel = {
  checkClaudeStatus: 'claude-code:check-status',
  copyText: 'clipboard:write-text'
} as const

declare global {
  interface Window {
    ultra: UltraApi
  }
}
