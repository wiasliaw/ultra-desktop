import { expect, it } from 'vitest'
import { AGENT_RUNNER_PACKAGE_NAME } from './index'

it('exports the package name', () => {
  expect(AGENT_RUNNER_PACKAGE_NAME).toBe('@ultra-desktop/agent-runner')
})
