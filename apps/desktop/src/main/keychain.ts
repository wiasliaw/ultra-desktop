import type { CommandLine } from 'electron'

/**
 * A test driver starts the app with switches that swap the keychain of the
 * system for a fixed key, so a test never touches the keychain of the person
 * who runs it. A run against real servers asks for the keychain of the system
 * with ULTRA_SYSTEM_KEYCHAIN=1: no real token is stored under the fixed key.
 * Call this before the app is ready.
 */
export function keepSystemKeychain(commandLine: Pick<CommandLine, 'removeSwitch'>, env: NodeJS.ProcessEnv): void {
  if (env.ULTRA_SYSTEM_KEYCHAIN !== '1') return
  commandLine.removeSwitch('use-mock-keychain')
  commandLine.removeSwitch('password-store')
}
