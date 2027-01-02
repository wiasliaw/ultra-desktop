import type { ChatEvent, ChatState, ChatStatus } from './chat'

/** What the session list shows of one session. The messages are not part of it. */
export interface SessionSummary {
  readonly id: string
  readonly title: string
  readonly pinned: boolean
  readonly archived: boolean
  /** The time of the last message or of the last end of a turn, as an ISO string. */
  readonly lastActivityAt: string
  /** A turn ended while the session was not on the screen, and the user has not opened the session since. */
  readonly unread: boolean
  readonly status: ChatStatus
}

/** A session on the screen: its row and its messages. */
export interface SessionView {
  readonly summary: SessionSummary
  readonly chat: ChatState
}

export type OpenSessionResult = { readonly ok: true; readonly view: SessionView } | { readonly ok: false; readonly message: string }

/** A session whose title or messages hold the text of a search. `snippet` is a part of the first message that holds it. */
export interface SessionMatch {
  readonly summary: SessionSummary
  readonly snippet?: string
}

export type SessionEvent =
  | { readonly type: 'chat'; readonly sessionId: string; readonly event: ChatEvent }
  | { readonly type: 'summary'; readonly summary: SessionSummary }
  | { readonly type: 'removed'; readonly sessionId: string }

export const MAX_TITLE_LENGTH = 100
