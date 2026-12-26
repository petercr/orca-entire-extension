// Entire on Linux keeps its login in the desktop keyring, which starts locked each time WSL starts. The
// first Entire call that needs the login opens the keyring's password window and gives up after a few
// seconds, while the window stays open. So the worker gives Entire longer, says what to do, and reads
// again once the keyring is unlocked.
import { setTimeout as sleep } from 'node:timers/promises'
import { workspaceHost } from './hosts.mjs'
import { desktopEnv, run } from './process.mjs'

// Entire's own wait is 5 s. This has to leave time for the rest of the call within a child's 15 s
// (process.mjs). Entire ignores a value without a unit.
export const KEYRING_TIMEOUT = '10s'

const CHECK_EVERY_MS = 3000
// Each check starts wsl.exe, so they stop after a while; the panel's next read starts them again.
const WATCH_MS = 120_000

// Entire's words for a keyring that didn't open in time, and for a password window that was dismissed.
export function isKeyringFailure(result) {
  return result.code !== 0 && /OS keyring .*appears unavailable|failed to unlock correct collection/i.test(`${result.stderr}\n${result.stdout}`)
}

export function keyringMessage(host) {
  const keyring = host?.kind === 'wsl' ? 'your WSL keyring' : 'your keyring'
  return `Entire can't read its login because ${keyring} is locked. Enter its password in the window that opened, or use ↻ to open the window again.`
}

// Whether the distro's default keyring is locked, or null when that can't be told. Reading the property
// never opens the password window. It runs in a login shell as Entire does (entireCommand in hosts.mjs), so
// both reach the same D-Bus session, whatever the profile sets.
export async function wslKeyringLocked(distro, { runCommand = run } = {}) {
  const property = ['org.freedesktop.secrets', '/org/freedesktop/secrets/aliases/default', 'org.freedesktop.Secret.Collection', 'Locked']
  const args = ['-d', distro, '-e', 'bash', '-lc', 'exec busctl "$@"', 'busctl', '--user', 'get-property', ...property]
  const result = await runCommand('wsl.exe', args, { env: desktopEnv(), timeoutMs: 5000 }).catch(() => null)
  const value = result?.code === 0 ? /^b (true|false)\s*$/m.exec(result.stdout) : null
  return value ? value[1] === 'true' : null
}

// The WSL distro whose locked keyring kept Entire from reading this snapshot or panel entry, or null.
export function lockedDistro({ workspace, locked }) {
  if (!locked || !workspace?.path || workspace.server) return null
  return workspaceHost(workspace.path).distro ?? null
}

// Follows the keyring after a read it was locked for, and calls onUnlock(distro) once it is open. One
// watch runs per distro, and it lasts until onUnlock is done, so a read in there that fails the same way
// starts no other and can't loop. A read that began before the keyring opened can end after it and put its
// failure back, so onUnlock runs once more after one of those.
export function createKeyringWatch({ onUnlock, locked = wslKeyringLocked, wait = sleep, now = Date.now, log = console }) {
  const watching = new Map()

  async function follow(distro, watch) {
    const end = now() + WATCH_MS
    for (;;) {
      const state = await locked(distro)
      if (state === false) {
        watch.openedAt = now()
        do {
          watch.again = false
          await onUnlock(distro)
        } while (watch.again)
        return
      }
      if (state === null || now() >= end) return
      await wait(CHECK_EVERY_MS)
    }
  }

  return {
    // Resolves when the watch is over; the worker doesn't wait for it.
    note(snapshot) {
      const distro = lockedDistro(snapshot)
      if (!distro) return null
      const running = watching.get(distro)
      if (running) {
        if (running.openedAt !== null && Date.parse(snapshot.at) < running.openedAt) running.again = true
        return running.done
      }
      const watch = { openedAt: null, again: false, done: null }
      watching.set(distro, watch)
      watch.done = follow(distro, watch)
        .catch((error) => log.error(`Reading Entire after the keyring opened failed: ${error.message}`))
        .finally(() => watching.delete(distro))
      return watch.done
    }
  }
}
