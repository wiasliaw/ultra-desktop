import { resolve } from 'node:path'

export function userDataOverride(env: NodeJS.ProcessEnv): string | undefined {
  const dir = env.ULTRA_USER_DATA_DIR
  return dir ? resolve(dir) : undefined
}
