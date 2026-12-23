import { useEffect, useState } from 'react'
import type { ConnectorView } from '../../../shared/ultra-api'

export function useConnectors(): readonly ConnectorView[] {
  const [connectors, setConnectors] = useState<readonly ConnectorView[]>([])
  useEffect(() => {
    const unsubscribe = window.ultra.connectors.onChange(setConnectors)
    void window.ultra.connectors.list().then(setConnectors)
    return unsubscribe
  }, [])
  return connectors
}
