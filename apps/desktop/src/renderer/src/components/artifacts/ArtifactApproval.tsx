import { ShieldCheck } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { ArtifactView } from '../../../../shared/artifacts'

export function ArtifactApproval({ view, onApprove, onClose }: { view: ArtifactView; onApprove: () => void; onClose: () => void }) {
  const firstTime = view.approvalReason === 'first-time'
  return (
    <div className="scroll-thin flex h-full flex-col items-center overflow-y-auto px-6 py-10">
      <section aria-labelledby="artifact-approval-title" className="flex w-full max-w-sm flex-col gap-4">
        <div className="flex size-9 items-center justify-center rounded-lg bg-muted">
          <ShieldCheck className="size-[18px] text-muted-foreground" />
        </div>
        <div className="flex flex-col gap-1.5">
          <h3 id="artifact-approval-title" className="text-base font-semibold tracking-tight">
            {firstTime ? 'Allow this artifact to use your connectors?' : 'This artifact changed. Allow it again?'}
          </h3>
          <p className="text-[13px] leading-5 text-muted-foreground">
            {!firstTime && 'The agent changed this artifact, or a connector changed, after you approved it. '}
            While it is open, it can call the tools in this list with any values, also without a click from you. The app refuses every other call.
          </p>
        </div>
        <ul aria-label="Tools to approve" className="flex flex-col divide-y rounded-lg border bg-card">
          {view.needsApproval.map((tool) => (
            <li key={`${tool.connector}/${tool.tool}`} className="flex flex-col gap-1 px-3 py-2.5">
              <div className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate text-[13px]">
                  <span className="font-medium" title={tool.connectorUrl}>
                    {tool.connectorName}
                  </span>
                  <span className="mx-1.5 text-muted-foreground/60">·</span>
                  <span className="font-mono text-[12.5px]">{tool.tool}</span>
                </span>
                <span
                  className={
                    tool.readOnly
                      ? 'shrink-0 rounded-full border px-2 py-px text-[11px] font-medium text-muted-foreground'
                      : 'shrink-0 rounded-full border border-warning/40 bg-warning/10 px-2 py-px text-[11px] font-medium'
                  }
                >
                  {tool.readOnly ? 'Reads data' : 'Can change data'}
                </span>
              </div>
              {tool.available ? (
                tool.description && <p className="line-clamp-2 text-xs leading-4 text-muted-foreground">{tool.description}</p>
              ) : (
                <p className="text-xs leading-4 text-muted-foreground">This connector is not connected now. Calls fail until you connect it.</p>
              )}
            </li>
          ))}
        </ul>
        <div className="flex gap-2">
          <Button onClick={onApprove}>Allow</Button>
          <Button variant="ghost" onClick={onClose}>
            Not now
          </Button>
        </div>
      </section>
    </div>
  )
}
