import type { AddConnectorError, ConnectError, ConnectorStatus, McpGateway } from '@ultra-desktop/mcp-gateway'
import { BrowserWindow, clipboard, ipcMain, session, type IpcMainInvokeEvent, type WebContents } from 'electron'
import type { ApprovalDecision } from '../shared/chat'
import { IpcChannel, type ActionResult, type ConnectorView } from '../shared/ultra-api'
import type { ArtifactService } from './artifact-service'
import type { ChatService } from './chat-service'
import { checkClaudeStatus } from './claude-code'

const CONNECT_MESSAGES: Record<AddConnectorError, string> = {
  invalid_url: 'Enter the https:// URL of a remote MCP server.',
  duplicate: 'This server is already connected.',
  unreachable: 'No MCP server answered at this URL.',
  cancelled: 'The authorization was cancelled.',
  timed_out: 'The authorization took too long. Try again.',
  denied: 'The server refused the authorization.',
  failed: 'The connection failed. Check the URL and try again.'
}

// The page of a local server is also the top frame of a window. That window has
// a session of its own, and the app window has the default session.
function isAppWindow(contents: WebContents): boolean {
  return contents.session === session.defaultSession
}

export function broadcast(channel: string, payload: unknown): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed() && isAppWindow(window.webContents)) window.webContents.send(channel, payload)
  }
}

function toView(connector: ConnectorStatus): ConnectorView {
  return { id: connector.id, name: connector.name, url: connector.url, state: connector.state }
}

function failure(error: AddConnectorError | ConnectError): ActionResult {
  return { ok: false, message: CONNECT_MESSAGES[error] }
}

export function registerIpc({
  gateway,
  chat,
  artifacts,
  env
}: {
  gateway: McpGateway
  chat: ChatService
  artifacts: ArtifactService
  env: NodeJS.ProcessEnv
}): void {
  const handle = <Args extends unknown[], Result>(channel: string, handler: (...args: Args) => Result | Promise<Result>) => {
    ipcMain.handle(channel, (event: IpcMainInvokeEvent, ...args: unknown[]) => {
      if (event.senderFrame !== event.sender.mainFrame || !isAppWindow(event.sender)) throw new Error('This API is only available to the app window')
      return handler(...(args as Args))
    })
  }

  let pendingAdd: AbortController | undefined
  const listConnectors = async () => (await gateway.list()).map(toView)
  gateway.onChange(
    () =>
      void listConnectors().then(
        (connectors) => broadcast(IpcChannel.connectorsChanged, connectors),
        // The window keeps the list that it has. The next change sends a new one.
        () => undefined
      )
  )

  handle(IpcChannel.checkClaudeStatus, () => checkClaudeStatus(env))
  handle(IpcChannel.copyText, (text: string) => clipboard.writeText(String(text)))

  handle(IpcChannel.connectorsList, listConnectors)
  handle(IpcChannel.connectorsAdd, async (url: string): Promise<ActionResult> => {
    pendingAdd?.abort()
    const controller = new AbortController()
    pendingAdd = controller
    try {
      const result = await gateway.add(String(url), { signal: controller.signal })
      return result.ok ? { ok: true } : failure(result.error)
    } finally {
      if (pendingAdd === controller) pendingAdd = undefined
    }
  })
  handle(IpcChannel.connectorsCancelAdd, () => pendingAdd?.abort())
  handle(IpcChannel.connectorsReconnect, async (id: string): Promise<ActionResult> => {
    const result = await gateway.reconnect(String(id))
    return result.ok ? { ok: true } : failure(result.error)
  })
  handle(IpcChannel.connectorsRemove, (id: string) => gateway.remove(String(id)))

  handle(IpcChannel.chatGetState, () => chat.getState())
  handle(IpcChannel.chatSend, (text: string) => {
    void chat.send(String(text))
  })
  handle(IpcChannel.chatStop, () => chat.stop())
  handle(IpcChannel.chatReset, () => chat.reset())
  handle(IpcChannel.chatResolveApproval, (callId: string, decision: ApprovalDecision) => {
    if (decision === 'allow-once' || decision === 'allow-chat' || decision === 'deny') chat.resolveApproval(String(callId), decision)
  })

  handle(IpcChannel.artifactsList, () => artifacts.list())
  handle(IpcChannel.artifactsOpen, (id: string) => artifacts.open(String(id)))
  handle(IpcChannel.artifactsApprove, (id: string, version: string, shown: unknown) =>
    artifacts.approve(
      String(id),
      String(version),
      (Array.isArray(shown) ? shown : []).map((entry: Record<string, unknown> | null) => ({
        connector: String(entry?.connector),
        tool: String(entry?.tool),
        url: String(entry?.url)
      }))
    )
  )
  handle(IpcChannel.artifactsRemove, (id: string) => artifacts.remove(String(id)))
  handle(IpcChannel.artifactsCallTool, (id: string, connector: string, tool: string, args: unknown) =>
    artifacts.callTool(String(id), String(connector), String(tool), args)
  )
}
