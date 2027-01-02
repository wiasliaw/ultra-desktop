import { useCallback, useEffect, useReducer, useRef } from 'react'
import { emptyChat, reduceChat, type ApprovalDecision, type ChatState } from '../../../shared/chat'
import type { SessionEvent } from '../../../shared/sessions'

/** The session on the screen. An empty session has no id: it gets one with its first message. */
export interface ScreenSession {
  readonly id: string | undefined
  readonly chat: ChatState
}

export interface SessionControls {
  readonly session: ScreenSession
  send(text: string): void
  stop(): void
  resolveApproval(callId: string, decision: ApprovalDecision): void
  /** Starts the agent of the failed session on the screen again. A session that was never stored gives way to an empty one. */
  restart(): void
  /** Shows an empty session. The session on the screen before stays in the store. */
  startNew(): void
}

type Action = { readonly type: 'show'; readonly screen: ScreenSession } | SessionEvent

function reduce(screen: ScreenSession, action: Action): ScreenSession {
  if (action.type === 'show') return action.screen
  if (action.type === 'chat' && action.sessionId === screen.id) return { ...screen, chat: reduceChat(screen.chat, action.event) }
  return screen
}

const EMPTY: ScreenSession = { id: undefined, chat: emptyChat }

export function useSession(): SessionControls {
  const [session, dispatch] = useReducer(reduce, EMPTY)
  // Each change of the screen gets a number, so the answer of a create that the user left shows nothing.
  const screen = useRef(0)

  useEffect(() => {
    const unsubscribe = window.ultra.sessions.onEvent(dispatch)
    void window.ultra.sessions.openNew()
    return unsubscribe
  }, [])

  const { id } = session

  const send = useCallback(
    (text: string) => {
      if (id !== undefined) {
        void window.ultra.sessions.send(id, text)
        return
      }
      const change = ++screen.current
      // The message shows while the main process stores the new session.
      dispatch({ type: 'show', screen: { id: undefined, chat: { ...emptyChat, items: [{ kind: 'user', id: 'first', text }], status: 'starting' } } })
      window.ultra.sessions.create(text).then(
        (view) => {
          if (screen.current === change) dispatch({ type: 'show', screen: { id: view.summary.id, chat: view.chat } })
        },
        () => {
          if (screen.current !== change) return
          const items = [{ kind: 'user', id: 'first', text }, { kind: 'error', id: 'not-stored', message: 'The app could not store this session.' }] as const
          dispatch({ type: 'show', screen: { id: undefined, chat: { ...emptyChat, items, status: 'failed' } } })
        }
      )
    },
    [id]
  )

  const stop = useCallback(() => {
    if (id !== undefined) void window.ultra.sessions.stop(id)
  }, [id])

  const resolveApproval = useCallback(
    (callId: string, decision: ApprovalDecision) => {
      if (id !== undefined) void window.ultra.sessions.resolveApproval(id, callId, decision)
    },
    [id]
  )

  const startNew = useCallback(() => {
    screen.current += 1
    dispatch({ type: 'show', screen: EMPTY })
    void window.ultra.sessions.openNew()
  }, [])

  const restart = useCallback(() => {
    if (id === undefined) startNew()
    else void window.ultra.sessions.restart(id)
  }, [id, startNew])

  return { session, send, stop, resolveApproval, restart, startNew }
}
