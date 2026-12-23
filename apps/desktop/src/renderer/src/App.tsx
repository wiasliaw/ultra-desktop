import { SquarePen } from 'lucide-react'
import { useEffect } from 'react'
import { ChatView } from '@/components/chat/ChatView'
import { ConnectorsSection } from '@/components/connectors/ConnectorsSection'
import { ClaudeGuide } from '@/components/setup/ClaudeGuide'
import { AppShell } from '@/components/shell/AppShell'
import { SidebarEmpty, SidebarSection } from '@/components/shell/Sidebar'
import { Welcome } from '@/components/shell/Welcome'
import { Button } from '@/components/ui/button'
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

  const firstMessage = chat.items.find((item) => item.kind === 'user')?.text
  const title = status !== 'ready' ? undefined : firstMessage ? firstMessage.slice(0, TITLE_LENGTH) : 'New chat'

  return (
    <AppShell
      title={title}
      sidebar={
        <>
          <Button
            variant="ghost"
            className="h-8 justify-start gap-2 px-2 text-[13px] font-normal hover:bg-sidebar-accent"
            disabled={status !== 'ready' || chat.items.length === 0}
            onClick={() => void window.ultra.chat.reset()}
          >
            <SquarePen className="text-muted-foreground" />
            New chat
          </Button>
          <SidebarSection title="Artifacts">
            <SidebarEmpty>Artifacts that the agent builds appear here.</SidebarEmpty>
          </SidebarSection>
          <ConnectorsSection connectors={connectors} />
        </>
      }
    >
      {status === null ? (
        <p role="status" className="flex flex-1 items-center justify-center pb-16 text-[13px] text-muted-foreground">
          Checking your AI account
        </p>
      ) : status === 'ready' ? (
        <ChatView chat={chat} empty={<Welcome hasConnectors={connectors.length > 0} />} />
      ) : (
        <ClaudeGuide status={status} onCheckAgain={check} />
      )}
    </AppShell>
  )
}
