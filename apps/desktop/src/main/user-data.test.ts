import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { userDataOverride } from './user-data'

describe('userDataOverride', () => {
  it('returns an absolute ULTRA_USER_DATA_DIR as is', () => {
    expect(userDataOverride({ ULTRA_USER_DATA_DIR: '/tmp/ultra-data' })).toBe('/tmp/ultra-data')
  })

  it('resolves a relative ULTRA_USER_DATA_DIR against the working directory', () => {
    expect(userDataOverride({ ULTRA_USER_DATA_DIR: 'ultra-data' })).toBe(join(process.cwd(), 'ultra-data'))
  })

  it('returns undefined when ULTRA_USER_DATA_DIR is unset or empty', () => {
    expect(userDataOverride({})).toBeUndefined()
    expect(userDataOverride({ ULTRA_USER_DATA_DIR: '' })).toBeUndefined()
  })
})
