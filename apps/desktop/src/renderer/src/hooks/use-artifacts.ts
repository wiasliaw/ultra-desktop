import { useCallback, useEffect, useRef, useState } from 'react'
import type { ArtifactListEntry, ArtifactView } from '../../../shared/artifacts'
import { usePersistentState } from './use-persistent-state'

export type OpenArtifact =
  | { readonly state: 'loading'; readonly id: string }
  | { readonly state: 'ready'; readonly id: string; readonly view: ArtifactView }
  | { readonly state: 'failed'; readonly id: string; readonly message: string }

export function useArtifacts() {
  const [entries, setEntries] = useState<readonly ArtifactListEntry[]>([])
  const [openId, setOpenId] = usePersistentState<string | null>('shell.open-artifact', null)
  const [current, setCurrent] = useState<OpenArtifact>()
  const openIdRef = useRef(openId)
  openIdRef.current = openId

  const refreshList = useCallback(() => void window.ultra.artifacts.list().then(setEntries), [])

  const load = useCallback(async (id: string) => {
    const result = await window.ultra.artifacts.open(id)
    if (openIdRef.current !== id) return
    setCurrent(result.ok ? { state: 'ready', id, view: result.artifact } : { state: 'failed', id, message: result.message })
  }, [])

  const open = useCallback(
    (id: string) => {
      openIdRef.current = id
      setOpenId(id)
      setCurrent((previous) => (previous?.id === id ? previous : { state: 'loading', id }))
      void load(id)
    },
    [load, setOpenId]
  )

  const close = useCallback(() => {
    openIdRef.current = null
    setOpenId(null)
    setCurrent(undefined)
  }, [setOpenId])

  const approve = useCallback(async () => {
    const id = openIdRef.current
    if (!id) return
    const result = await window.ultra.artifacts.approve(id)
    if (openIdRef.current !== id) return
    setCurrent(result.ok ? { state: 'ready', id, view: result.artifact } : { state: 'failed', id, message: result.message })
  }, [])

  const remove = useCallback(
    async (id: string) => {
      if (openIdRef.current === id) close()
      await window.ultra.artifacts.remove(id)
    },
    [close]
  )

  useEffect(() => {
    refreshList()
    if (openIdRef.current) open(openIdRef.current)
    return window.ultra.artifacts.onEvent((event) => {
      refreshList()
      if (event.type === 'created') open(event.id)
      else if (event.type === 'updated' && openIdRef.current === event.id) void load(event.id)
    })
  }, [refreshList, open, load])

  return { entries, current: openId ? current : undefined, open, close, approve, remove }
}
