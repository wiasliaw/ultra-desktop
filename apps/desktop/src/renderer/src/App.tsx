import { Activity, useEffect, useState } from 'react'
import { ArtifactPanel } from '@/components/artifacts/ArtifactPanel'
import { ArtifactsPage } from '@/components/artifacts/ArtifactsPage'
import { ChatView } from '@/components/chat/ChatView'
import { ConnectorsPage } from '@/components/connectors/ConnectorsPage'
import { SettingsPage } from '@/components/settings/SettingsPage'
import { ClaudeGuide } from '@/components/setup/ClaudeGuide'
import { AppShell } from '@/components/shell/AppShell'
import { Navigation, PAGES, type View } from '@/components/shell/Navigation'
import { Welcome } from '@/components/shell/Welcome'
import { useArtifacts } from '@/hooks/use-artifacts'
import { useConnectors } from '@/hooks/use-connectors'
import { usePersistentState } from '@/hooks/use-persistent-state'
import { useSession } from '@/hooks/use-session'
import type { ClaudeStatus } from '../../shared/ultra-api'

const TITLE_LENGTH = 60

export function App() {
  // The last known status shows at once. The check takes a second or two
  // with the real Claude Code and corrects the screen when it differs.
  const [status, setStatus] = usePersistentState<ClaudeStatus | null>('claude.status', null)
  const check = () => void window.ultra.checkClaudeStatus().then(setStatus)
  useEffect(check, [])
  const connectors = useConnectors()
  const session = useSession()
  const { chat } = session.session
  const artifacts = useArtifacts()
  const [view, setView] = useState<View>('session')

  // The session on the screen gets a row at its first message.
  const firstMessage = chat.items.find((item) => item.kind === 'user')?.text
  const sessionTitle = firstMessage?.slice(0, TITLE_LENGTH)
  const title = view !== 'session' ? PAGES[view].label : status !== 'ready' ? undefined : (sessionTitle ?? 'New session')

  const newSession = () => {
    if (chat.items.length > 0) session.startNew()
    setView('session')
  }
  const openArtifact = (id: string) => {
    artifacts.open(id)
    setView('session')
  }

  // Each view stays mounted while another one is on the screen, so a view
  // switch keeps typed text, an open artifact and an authorization in progress.
  const mode = (name: View) => (view === name ? 'visible' : 'hidden')

  return (
    <AppShell
      title={title}
      panel={artifacts.current && <ArtifactPanel artifact={artifacts.current} onApprove={artifacts.approve} onClose={artifacts.close} />}
      panelHidden={view !== 'session'}
      sidebar={
        <Navigation
          view={view}
          sessions={sessionTitle === undefined ? [] : [{ title: sessionTitle }]}
          onNavigate={setView}
          onNewSession={newSession}
        />
      }
    >
      <Activity mode={mode('session')}>
        {status === null ? (
          <p role="status" className="flex flex-1 items-center justify-center pb-16 text-[13px] text-muted-foreground">
            Checking your AI account
          </p>
        ) : status === 'ready' ? (
          <ChatView chat={chat} controls={session} empty={<Welcome hasConnectors={connectors.length > 0} />} onOpenArtifact={artifacts.open} />
        ) : (
          <ClaudeGuide status={status} onCheckAgain={check} />
        )}
      </Activity>
      <Activity mode={mode('artifacts')}>
        <ArtifactsPage entries={artifacts.entries} openId={artifacts.current?.id} onOpen={openArtifact} onRemove={(id) => void artifacts.remove(id)} />
      </Activity>
      <Activity mode={mode('connectors')}>
        <ConnectorsPage connectors={connectors} />
      </Activity>
      <Activity mode={mode('settings')}>
        <SettingsPage />
      </Activity>
    </AppShell>
  )
}
