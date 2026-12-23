import type { Page } from '@playwright/test'
import { expect, send, type FakeAgent } from './fixtures'

export interface ArtifactInput {
  title: string
  html: string
  tools: { connector: string; tool: string }[]
}

/** Lets the fake agent create one artifact in a chat turn. */
export async function buildArtifact(window: Page, agent: FakeAgent, artifact: ArtifactInput): Promise<void> {
  await agent.script([
    { type: 'callTool', server: 'ultra', tool: 'artifact_create', arguments: { ...artifact } },
    { type: 'say', text: `I built ${artifact.title}.` },
    { type: 'end' }
  ])
  await send(window, `Build ${artifact.title}`)
  await expect(window.getByRole('log', { name: 'Conversation' }).getByText(`I built ${artifact.title}.`)).toBeVisible()
}

export const panelOf = (window: Page) => window.getByRole('complementary', { name: 'Artifact' })
export const frameOf = (window: Page) => panelOf(window).frameLocator('iframe')
export const artifactIds = (window: Page) => window.evaluate(async () => (await self.ultra.artifacts.list()).map((entry) => entry.id))
