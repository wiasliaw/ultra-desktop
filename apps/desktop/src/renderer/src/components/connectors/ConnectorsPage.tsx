import { LoaderCircle, Plus, Trash2, X } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { IconButton } from '@/components/shell/IconButton'
import { Page, PageEmpty } from '@/components/shell/Page'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import type { ConnectorView } from '../../../../shared/ultra-api'

const STATE_LABEL: Record<ConnectorView['state'], string> = {
  connected: 'Connected',
  authorizing: 'Authorizing',
  needs_reauth: 'Needs to reconnect'
}

function AddConnectorForm({ onDone }: { onDone: () => void }) {
  const [url, setUrl] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string>()
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => input.current?.focus(), [])

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (pending || url.trim() === '') return
    setPending(true)
    setError(undefined)
    const result = await window.ultra.connectors.add(url.trim())
    setPending(false)
    if (result.ok) onDone()
    else {
      setError(result.message)
      input.current?.focus()
    }
  }

  return (
    <form aria-label="Add a connector" onSubmit={(event) => void submit(event)} className="flex flex-col gap-2 px-2 pt-1 pb-2">
      <Input
        ref={input}
        value={url}
        disabled={pending}
        onChange={(event) => setUrl(event.target.value)}
        placeholder="https://example.com/mcp"
        aria-label="MCP server URL"
        aria-invalid={error !== undefined}
        aria-describedby="add-connector-status"
        spellCheck={false}
        autoComplete="off"
      />
      <div id="add-connector-status" className="empty:hidden">
        {pending ? (
          <p role="status" className="flex items-start gap-1.5 text-xs leading-4 text-muted-foreground">
            <LoaderCircle className="mt-px size-3.5 shrink-0 animate-spin" />
            Finish the authorization in your browser.
          </p>
        ) : error ? (
          <p role="alert" className="selectable text-xs leading-4 text-destructive">
            {error}
          </p>
        ) : null}
      </div>
      <div className="flex gap-1.5">
        {pending ? (
          <Button type="button" size="sm" variant="outline" className="flex-1" onClick={() => void window.ultra.connectors.cancelAdd()}>
            Cancel
          </Button>
        ) : (
          <>
            <Button type="submit" size="sm" className="flex-1" disabled={url.trim() === ''}>
              Connect
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={onDone}>
              Close
            </Button>
          </>
        )}
      </div>
    </form>
  )
}

function ConnectorRow({ connector }: { connector: ConnectorView }) {
  const [confirming, setConfirming] = useState(false)
  const [error, setError] = useState<string>()

  const reconnect = async () => {
    setError(undefined)
    const result = await window.ultra.connectors.reconnect(connector.id)
    if (!result.ok) setError(result.message)
  }

  const remove = async () => {
    setError(undefined)
    try {
      await window.ultra.connectors.remove(connector.id)
    } catch {
      setConfirming(false)
      setError('The connector was not removed. Try again.')
    }
  }

  if (confirming) {
    return (
      <li className="flex h-8 items-center gap-1 rounded-md bg-sidebar-accent pr-1 pl-2">
        <span className="min-w-0 flex-1 truncate text-[13px]">Remove {connector.name}?</span>
        <Button size="sm" variant="destructive" className="h-6 px-2" onClick={() => void remove()}>
          Remove
        </Button>
        <IconButton label="Keep connector" onClick={() => setConfirming(false)}>
          <X />
        </IconButton>
      </li>
    )
  }

  return (
    <li className="flex flex-col">
      <div className="group flex h-8 items-center gap-2 rounded-md pr-1 pl-2 hover:bg-sidebar-accent focus-within:bg-sidebar-accent">
        <span
          aria-hidden
          className={cn(
            'size-2 shrink-0 rounded-full',
            connector.state === 'connected' && 'bg-success',
            connector.state === 'needs_reauth' && 'bg-warning',
            connector.state === 'authorizing' && 'animate-pulse bg-muted-foreground'
          )}
        />
        <span title={connector.url} className="min-w-0 flex-1 truncate text-[13px]">
          {connector.name}
        </span>
        <span className="sr-only">{STATE_LABEL[connector.state]}</span>
        {connector.state === 'needs_reauth' && (
          <Button size="sm" variant="outline" className="h-6 px-2" onClick={() => void reconnect()}>
            Reconnect
          </Button>
        )}
        {connector.state === 'authorizing' && <span className="text-xs text-muted-foreground">Authorizing</span>}
        <span className="opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
          <IconButton label={`Remove ${connector.name}`} side="right" onClick={() => setConfirming(true)}>
            <Trash2 />
          </IconButton>
        </span>
      </div>
      {error && (
        <p role="alert" className="selectable px-2 pb-1 text-xs leading-4 text-destructive">
          {error}
        </p>
      )}
    </li>
  )
}

export function ConnectorsPage({ connectors }: { connectors: readonly ConnectorView[] }) {
  const [adding, setAdding] = useState(false)
  return (
    <Page
      title="Connectors"
      description="Remote MCP servers that you added."
      action={
        !adding && (
          <Button variant="outline" size="sm" onClick={() => setAdding(true)}>
            <Plus />
            Add connector
          </Button>
        )
      }
    >
      <div className="mt-4 max-w-[300px]">
        {adding && <AddConnectorForm onDone={() => setAdding(false)} />}
        {connectors.length === 0 ? (
          !adding && <PageEmpty>Add a remote MCP server by its URL.</PageEmpty>
        ) : (
          <ul aria-label="Connectors" className="flex flex-col gap-px">
            {connectors.map((connector) => (
              <ConnectorRow key={connector.id} connector={connector} />
            ))}
          </ul>
        )}
      </div>
    </Page>
  )
}
