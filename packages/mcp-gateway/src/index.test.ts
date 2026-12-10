import { expect, it } from 'vitest'
import { GATEWAY_PACKAGE_NAME } from './index'

it('exports the package name', () => {
  expect(GATEWAY_PACKAGE_NAME).toBe('@ultra-desktop/mcp-gateway')
})
