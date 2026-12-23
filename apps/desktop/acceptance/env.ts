/**
 * The environment of an app that talks to real servers. Playwright starts the
 * app with a fixed key in place of the keychain of the system. A run that
 * stores real tokens asks the app for the keychain of the system.
 */
export function acceptanceEnv(userDataDir: string): { ULTRA_USER_DATA_DIR: string; ULTRA_SYSTEM_KEYCHAIN: string } {
  return { ULTRA_USER_DATA_DIR: userDataDir, ULTRA_SYSTEM_KEYCHAIN: '1' }
}

/**
 * Arguments for an app that a script starts, after the app folder. When an app
 * was killed, macOS asks at its next start whether to reopen its windows, in a
 * dialog that holds the start until a person answers. A script has no person,
 * so this setting tells macOS to skip the saved window state and the dialog.
 */
export const SCRIPTED_LAUNCH_ARGS = ['-ApplePersistenceIgnoreState', 'YES'] as const

/** How the acceptance run starts the built app in `appDir`. */
export function acceptanceLaunch(appDir: string, userDataDir: string, baseEnv: NodeJS.ProcessEnv): { args: string[]; env: Record<string, string> } {
  const env = Object.fromEntries(Object.entries({ ...baseEnv, ...acceptanceEnv(userDataDir) }).filter((entry): entry is [string, string] => entry[1] !== undefined))
  return { args: [appDir, ...SCRIPTED_LAUNCH_ARGS], env }
}
