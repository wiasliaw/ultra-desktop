import { useEffect, useState } from 'react'
import { AppShell } from '@/components/shell/AppShell'
import { SidebarEmpty, SidebarSection } from '@/components/shell/Sidebar'
import { Welcome } from '@/components/shell/Welcome'
import { ClaudeGuide } from '@/components/setup/ClaudeGuide'
import type { ClaudeStatus } from '../../shared/ultra-api'

export function App() {
  const [status, setStatus] = useState<ClaudeStatus>()
  const check = () => void window.ultra.checkClaudeStatus().then(setStatus)
  useEffect(check, [])

  return (
    <AppShell
      title={status === 'ready' ? 'New chat' : undefined}
      sidebar={
        <>
          <SidebarSection title="Artifacts">
            <SidebarEmpty>Artifacts that the agent builds appear here.</SidebarEmpty>
          </SidebarSection>
          <SidebarSection title="Connectors">
            <SidebarEmpty>No connectors yet.</SidebarEmpty>
          </SidebarSection>
        </>
      }
    >
      {status === undefined ? null : status === 'ready' ? <Welcome /> : <ClaudeGuide status={status} onCheckAgain={check} />}
    </AppShell>
  )
}
