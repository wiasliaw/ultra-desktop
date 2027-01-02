export type ToolStatus = 'awaiting-approval' | 'running' | 'succeeded' | 'failed' | 'denied'

export type ApprovalDecision = 'allow-once' | 'allow-chat' | 'deny'

export type ChatItem =
  | { readonly kind: 'user'; readonly id: string; readonly text: string }
  | { readonly kind: 'assistant'; readonly id: string; readonly text: string }
  | {
      readonly kind: 'tool'
      readonly id: string
      readonly serverName: string
      readonly tool: string
      readonly args: Readonly<Record<string, unknown>>
      readonly status: ToolStatus
      readonly message?: string
    }
  | { readonly kind: 'artifact'; readonly id: string; readonly artifactId: string; readonly title: string; readonly action: 'created' | 'updated' }
  | { readonly kind: 'error'; readonly id: string; readonly message: string }

/** An artifact card as a host tool reports it. The session gives it an id. */
export type ArtifactCard = Omit<Extract<ChatItem, { kind: 'artifact' }>, 'kind' | 'id'>

export type ChatStatus = 'idle' | 'starting' | 'running' | 'failed'

export interface ChatState {
  readonly items: readonly ChatItem[]
  readonly status: ChatStatus
  readonly thinking: boolean
  readonly connectorsChanged: boolean
}

export type ChatEvent =
  | { readonly type: 'reset' }
  | { readonly type: 'status'; readonly status: ChatStatus }
  | { readonly type: 'thinking' }
  | { readonly type: 'connectors-changed' }
  | { readonly type: 'item'; readonly item: ChatItem }
  | { readonly type: 'text'; readonly id: string; readonly text: string }
  | { readonly type: 'tool-status'; readonly id: string; readonly status: ToolStatus; readonly message?: string }

export const emptyChat: ChatState = { items: [], status: 'idle', thinking: false, connectorsChanged: false }

export function reduceChat(state: ChatState, event: ChatEvent): ChatState {
  switch (event.type) {
    case 'reset':
      return emptyChat
    case 'status':
      return { ...state, status: event.status, thinking: false }
    case 'thinking':
      return { ...state, thinking: true }
    case 'connectors-changed':
      return { ...state, connectorsChanged: true }
    case 'item':
      return { ...state, thinking: false, items: [...state.items, event.item] }
    case 'text': {
      const last = state.items.at(-1)
      if (last?.kind === 'assistant' && last.id === event.id) {
        return { ...state, thinking: false, items: [...state.items.slice(0, -1), { ...last, text: last.text + event.text }] }
      }
      return { ...state, thinking: false, items: [...state.items, { kind: 'assistant', id: event.id, text: event.text }] }
    }
    case 'tool-status':
      return {
        ...state,
        items: state.items.map((item) =>
          item.kind === 'tool' && item.id === event.id ? { ...item, status: event.status, message: event.message } : item
        )
      }
  }
}
