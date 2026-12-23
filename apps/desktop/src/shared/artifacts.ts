import type { UiSpec } from './artifact-ui'

export interface ToolRefView {
  readonly connector: string
  readonly connectorName: string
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

interface ArtifactViewBase extends ArtifactSummary {
  readonly tools: readonly ToolRefView[]
  readonly needsApproval: readonly ToolRefView[]
}

export type HtmlArtifactView = ArtifactViewBase & { readonly kind: 'html'; readonly src: string; readonly sandbox: string }
export type DeclarativeArtifactView = ArtifactViewBase & { readonly kind: 'declarative'; readonly ui: UiSpec }
export type ArtifactView = HtmlArtifactView | DeclarativeArtifactView

export type OpenArtifactResult = { readonly ok: true; readonly artifact: ArtifactView } | { readonly ok: false; readonly message: string }

export type ArtifactToolResult =
  | { readonly ok: true; readonly result: unknown }
  | { readonly ok: false; readonly message: string }

export type ArtifactEvent =
  | { readonly type: 'list-changed' }
  | { readonly type: 'created'; readonly id: string }
  | { readonly type: 'updated'; readonly id: string }
