import { entireCommand } from './hosts.mjs'
import { isKeyringFailure, keyringMessage, KEYRING_TIMEOUT } from './keyring.mjs'
import { desktopEnv, run } from './process.mjs'

export function runEntire(host, args, { signal, timeoutMs } = {}) {
  const { command, args: argv, cwd } = entireCommand(host, args)
  return run(command, argv, { cwd, env: entireEnv(), signal, timeoutMs })
}

// Entire sends usage analytics from a detached `entire __send_analytics` child. On Windows that child has
// no console, so every git it runs opens a terminal window. The plugin's calls are background reads, so
// they opt out of analytics. They also give a locked keyring longer to open (keyring.mjs). WSLENV carries
// both into WSL.
export function entireEnv(env = desktopEnv()) {
  const own = { ENTIRE_TELEMETRY_OPTOUT: '1', ENTIRE_KEYRING_TIMEOUT: KEYRING_TIMEOUT }
  return { ...env, ...own, WSLENV: [env.WSLENV, ...Object.keys(own)].filter(Boolean).join(':') }
}

// Entire explains a failure in one line, on stderr or stdout depending on the command. A locked
// keyring gets a line that says what to do, for the host Entire ran on.
export function failureLine(result, host = null) {
  if (result.timedOut) return `timed out after ${result.ms} ms`
  if (isKeyringFailure(result)) return keyringMessage(host)
  return (result.stderr.trim() || result.stdout.trim() || `exit ${result.code}`).split('\n')[0]
}
