import { useCallback, useEffect, useRef, useState } from 'react'
import type { ArtifactListEntry, ArtifactView, OpenArtifactResult } from '../../../shared/artifacts'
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

  // Answers can arrive out of order. Only the answer to the newest request is shown.
  const latestRequest = useRef(0)
  const show = useCallback(async (id: string, request: Promise<OpenArtifactResult>) => {
    const ticket = ++latestRequest.current
    const result = await request.catch((): OpenArtifactResult => ({ ok: false, message: 'The app could not open this artifact.' }))
    if (openIdRef.current !== id || ticket !== latestRequest.current) return
    setCurrent(result.ok ? { state: 'ready', id, view: result.artifact } : { state: 'failed', id, message: result.message })
  }, [])

  const load = useCallback((id: string) => show(id, window.ultra.artifacts.open(id)), [show])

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

  // The answer names what was on the screen at the click: the version of the artifact and the tools.
  const approve = useCallback(
    (view: ArtifactView) =>
      void show(
        view.id,
        window.ultra.artifacts.approve(
          view.id,
          view.updatedAt,
          view.needsApproval.map((tool) => ({ connector: tool.connector, tool: tool.tool, url: tool.connectorUrl }))
        )
      ),
    [show]
  )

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
    const offArtifacts = window.ultra.artifacts.onEvent((event) => {
      refreshList()
      if (event.type === 'created') open(event.id)
      else if (event.type === 'updated' && openIdRef.current === event.id) void load(event.id)
    })
    // An approval names a server. When the connectors change, the open artifact can need a new one.
    const offConnectors = window.ultra.connectors.onChange(() => {
      if (openIdRef.current) void load(openIdRef.current)
    })
    return () => {
      offArtifacts()
      offConnectors()
    }
  }, [refreshList, open, load])

  return { entries, current: openId ? current : undefined, open, close, approve, remove }
}
