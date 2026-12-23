export interface ToolRefView {
  readonly connector: string
  readonly connectorName: string
  /** The server that the connector points at now. Empty when no such connector exists. */
  readonly connectorUrl: string
  readonly tool: string
  readonly title?: string
  readonly description?: string
  readonly readOnly: boolean
  readonly available: boolean
}

export interface ArtifactSummary {
  readonly id: string
  readonly title: string
  readonly updatedAt: string
}

export type ArtifactListEntry =
  | ({ readonly ok: true } & ArtifactSummary)
  | { readonly ok: false; readonly id: string }

/** One tool on one server, as the approval screen showed it. */
export interface ToolApproval {
  readonly connector: string
  readonly tool: string
  readonly url: string
}

export interface ArtifactView extends ArtifactSummary {
  readonly src: string
  readonly sandbox: string
  readonly needsApproval: readonly ToolRefView[]
  /** Why the artifact asks: it never asked before, or the agent changed it after an approval. */
  readonly approvalReason: 'first-time' | 'changed'
}

export type OpenArtifactResult = { readonly ok: true; readonly artifact: ArtifactView } | { readonly ok: false; readonly message: string }

export type ArtifactToolResult =
  | { readonly ok: true; readonly result: unknown }
  | { readonly ok: false; readonly message: string }

export type ArtifactEvent =
  | { readonly type: 'list-changed' }
  | { readonly type: 'created'; readonly id: string }
  | { readonly type: 'updated'; readonly id: string }
