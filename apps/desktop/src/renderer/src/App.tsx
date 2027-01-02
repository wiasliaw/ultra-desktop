import { useEffect, useState } from 'react'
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
import { useChat } from '@/hooks/use-chat'
import { useConnectors } from '@/hooks/use-connectors'
import { usePersistentState } from '@/hooks/use-persistent-state'
import type { ClaudeStatus } from '../../shared/ultra-api'

const TITLE_LENGTH = 60

export function App() {
  // The last known status shows at once. The check takes a second or two
  // with the real Claude Code and corrects the screen when it differs.
  const [status, setStatus] = usePersistentState<ClaudeStatus | null>('claude.status', null)
  const check = () => void window.ultra.checkClaudeStatus().then(setStatus)
  useEffect(check, [])
  const connectors = useConnectors()
  const chat = useChat()
  const artifacts = useArtifacts()
  const [view, setView] = useState<View>('session')

  // The main process holds one session. It gets a row at its first message.
  const firstMessage = chat.items.find((item) => item.kind === 'user')?.text
  const sessionTitle = firstMessage?.slice(0, TITLE_LENGTH)
  const title = view !== 'session' ? PAGES[view].label : status !== 'ready' ? undefined : (sessionTitle ?? 'New session')

  const newSession = () => {
    if (chat.items.length > 0) void window.ultra.chat.reset()
    setView('session')
  }
  const openArtifact = (id: string) => {
    artifacts.open(id)
    setView('session')
  }

  return (
    <AppShell
      title={title}
      panel={
        view === 'session' &&
        artifacts.current && <ArtifactPanel artifact={artifacts.current} onApprove={artifacts.approve} onClose={artifacts.close} />
      }
      sidebar={
        <Navigation
          view={view}
          sessions={sessionTitle === undefined ? [] : [{ title: sessionTitle }]}
          onNavigate={setView}
          onNewSession={newSession}
        />
      }
    >
      {view === 'artifacts' ? (
        <ArtifactsPage entries={artifacts.entries} openId={artifacts.current?.id} onOpen={openArtifact} onRemove={(id) => void artifacts.remove(id)} />
      ) : view === 'connectors' ? (
        <ConnectorsPage connectors={connectors} />
      ) : view === 'settings' ? (
        <SettingsPage />
      ) : status === null ? (
        <p role="status" className="flex flex-1 items-center justify-center pb-16 text-[13px] text-muted-foreground">
          Checking your AI account
        </p>
      ) : status === 'ready' ? (
        <ChatView chat={chat} empty={<Welcome hasConnectors={connectors.length > 0} />} onOpenArtifact={artifacts.open} />
      ) : (
        <ClaudeGuide status={status} onCheckAgain={check} />
      )}
    </AppShell>
  )
}
