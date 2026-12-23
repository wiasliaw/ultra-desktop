import { describe, expect, it } from 'vitest'
import { acceptanceEnv } from '../../acceptance/env'
import { keepSystemKeychain } from './keychain'

function removedSwitches(env: NodeJS.ProcessEnv): string[] {
  const removed: string[] = []
  keepSystemKeychain({ removeSwitch: (name) => void removed.push(name) }, env)
  return removed
}

describe('keepSystemKeychain', () => {
  it('takes the fixed-key switches away for the acceptance run, which stores real tokens', () => {
    expect(removedSwitches(acceptanceEnv('/some/folder')).sort()).toEqual(['password-store', 'use-mock-keychain'])
  })

  it('leaves the switches of a test driver in place otherwise', () => {
    expect(removedSwitches({})).toEqual([])
    expect(removedSwitches({ ULTRA_SYSTEM_KEYCHAIN: '0' })).toEqual([])
  })
})
