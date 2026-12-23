import { useEffect, useReducer } from 'react'
import { emptyChat, reduceChat, type ChatEvent, type ChatState } from '../../../shared/chat'

type Action = { type: 'hydrate'; state: ChatState } | ChatEvent

function reduce(state: ChatState, action: Action): ChatState {
  return action.type === 'hydrate' ? action.state : reduceChat(state, action)
}

export function useChat(): ChatState {
  const [state, dispatch] = useReducer(reduce, emptyChat)
  useEffect(() => {
    let live = true
    let hydrated = false
    const unsubscribe = window.ultra.chat.onEvent((event) => {
      if (hydrated) dispatch(event)
    })
    void window.ultra.chat.getState().then((snapshot) => {
      if (!live) return
      hydrated = true
      dispatch({ type: 'hydrate', state: snapshot })
    })
    return () => {
      live = false
      unsubscribe()
    }
  }, [])
  return state
}
