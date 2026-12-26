import test from 'node:test'
import assert from 'node:assert/strict'
import { failureLine } from '../src/worker/entire-cli.mjs'
import { createKeyringWatch, isKeyringFailure, lockedDistro, wslKeyringLocked } from '../src/worker/keyring.mjs'
import { createPanelData } from '../src/worker/panel.mjs'
import { collectTrails } from '../src/worker/trails.mjs'

// Entire's own words (0.12.3-nightly) for a password window nobody answered, and for one dismissed.
const TIMED_OUT =
  'resolve project: refresh login token: load core token: read access token: get timed out: OS keyring (Secret Service (D-Bus)) appears unavailable; set ENTIRE_KEYRING_TIMEOUT to a longer duration to wait further: context deadline exceeded'
const DISMISSED = "resolve project: refresh login token: load core token: read access token: failed to unlock correct collection '/org/freedesktop/secrets/collection/login'"
const failed = (stderr) => ({ code: 1, timedOut: false, stdout: '', stderr, ms: 5000 })
const wsl = { kind: 'wsl', distro: 'Ubuntu', path: '/home/me/app' }

const snapshot = (steps, path = '\\\\wsl.localhost\\Ubuntu\\home\\me\\app', at = '2026-12-26T12:00:00Z') => ({
  at,
  workspace: { name: 'app', branch: 'main', path, terminals: ['t1'] },
  problem: null,
  steps,
  data: {}
})
const LOCKED = [{ key: 'trail', label: 'Trail', ok: false, optional: true, locked: true, text: 'locked' }]

test('a locked keyring reads as what to do, not as Entire says it', () => {
  for (const text of [TIMED_OUT, DISMISSED]) {
    assert.equal(isKeyringFailure(failed(text)), true)
    assert.match(failureLine(failed(text), wsl), /your WSL keyring is locked.*Enter its password.*↻/)
    assert.match(failureLine(failed(text), { kind: 'local' }), /your keyring is locked/)
    // The panel takes these words for a branch without a trail, and would hide the message.
    assert.doesNotMatch(failureLine(failed(text), wsl), /no discoverable|no trail|not on Entire/i)
  }
  const other = 'branch "main" has no discoverable project trail'
  assert.equal(isKeyringFailure(failed(other)), false)
  assert.equal(failureLine(failed(other), wsl), other)
  assert.equal(isKeyringFailure({ ...failed(''), code: 0, stdout: TIMED_OUT }), false, 'a trail about this error is no failure')
})

test("listing the repository's trails says when the keyring was locked", async () => {
  const origin = 'https://github.com/me/app.git'
  const { step } = await collectTrails(wsl, { origin, run: async () => failed(TIMED_OUT) })
  assert.equal(step.locked, true)
  assert.match(step.text, /WSL keyring is locked/)
  const { step: other } = await collectTrails(wsl, { origin, run: async () => failed('boom') })
  assert.equal(other.locked, undefined)
})

test('the lock is read without a shell, and anything unexpected is unknown', async () => {
  const answers = async (result) => {
    let call
    const state = await wslKeyringLocked('Ubuntu', { runCommand: async (command, args) => ((call = [command, ...args]), result) })
    return { state, call }
  }
  const { state, call } = await answers({ code: 0, stdout: 'b true\n' })
  assert.equal(state, true)
  assert.deepEqual(call.slice(0, 6), ['wsl.exe', '-d', 'Ubuntu', '-e', 'busctl', '--user'])
  assert.equal((await answers({ code: 0, stdout: 'b false\n' })).state, false)
  assert.equal((await answers({ code: 1, stdout: '' })).state, null)
  assert.equal((await answers({ code: 0, stdout: 'huh' })).state, null)
  assert.equal(await wslKeyringLocked('Ubuntu', { runCommand: async () => { throw new Error('no wsl') } }), null)
})

test('only a WSL workspace whose read met a locked keyring is followed', () => {
  assert.equal(lockedDistro(snapshot(LOCKED)), 'Ubuntu')
  assert.equal(lockedDistro(snapshot([{ ...LOCKED[0], locked: undefined }])), null)
  assert.equal(lockedDistro(snapshot(LOCKED, 'C:\\app')), null)
  assert.equal(lockedDistro({ workspace: null, steps: [] }), null)
  const onServer = snapshot(LOCKED, '/home/me/app')
  onServer.workspace.server = { environment: 'VPS' }
  assert.equal(lockedDistro(onServer), null)
})

// A watch on a fake clock: `states` are the lock's successive answers, the last one repeating.
function watched(states, onUnlock = async () => {}) {
  let clock = 0
  const seen = { checks: 0, unlocked: [], errors: [] }
  const watch = createKeyringWatch({
    locked: async () => states[Math.min(seen.checks++, states.length - 1)],
    onUnlock: async (distro) => {
      seen.unlocked.push(distro)
      await onUnlock(watch)
    },
    wait: async (ms) => void (clock += ms),
    now: () => clock,
    log: { error: (line) => seen.errors.push(line) }
  })
  return { watch, seen, clock: () => clock }
}

test('the watch reads again as soon as the keyring opens, once', async () => {
  const { watch, seen } = watched([true, true, false])
  const first = watch.note(snapshot(LOCKED))
  assert.equal(watch.note(snapshot(LOCKED)), first, 'a second locked read joins the watch')
  await first
  assert.deepEqual([seen.checks, seen.unlocked], [3, ['Ubuntu']])
  assert.equal(watch.note(snapshot([])), null)
  await watch.note(snapshot(LOCKED))
  assert.equal(seen.unlocked.length, 2, 'a later lock is followed again')
})

test('the watch gives up on a keyring that stays locked, or whose lock it cannot read', async () => {
  const stuck = watched([true])
  await stuck.watch.note(snapshot(LOCKED))
  assert.deepEqual(stuck.seen.unlocked, [])
  assert.equal(stuck.clock(), 120_000)
  const unknown = watched([null])
  await unknown.watch.note(snapshot(LOCKED))
  assert.deepEqual([unknown.seen.checks, unknown.seen.unlocked], [1, []])
})

test('a read after the unlock that fails the same way starts no loop', async () => {
  const { watch, seen } = watched([false], async (self) => void self.note(snapshot(LOCKED)))
  await watch.note(snapshot(LOCKED))
  assert.deepEqual([seen.checks, seen.unlocked.length], [1, 1])
  const failing = watched([false], async () => { throw new Error('boom') })
  await failing.watch.note(snapshot(LOCKED))
  assert.match(failing.seen.errors[0], /boom/)
})

test('an entry the keyring kept from being read is read again however recent it is', async () => {
  const clock = Date.parse('2026-12-26T12:00:10Z')
  let reads = 0
  const panel = createPanelData({
    collect: async () => (reads++, snapshot([], undefined, '2026-12-26T12:00:10Z')),
    readContext: async () => ({ displayName: 'app', branch: 'main', terminals: [{ id: 't1' }] }),
    now: () => clock
  })
  panel.expire(() => true)
  panel.add(snapshot(LOCKED))
  panel.expire(() => false)
  await panel.read({ maxAgeMs: 60_000 })
  assert.equal(reads, 0)
  panel.expire((entry) => lockedDistro(entry) === 'Ubuntu')
  await panel.read({ maxAgeMs: 60_000 })
  assert.equal(reads, 1)
  await panel.read({ maxAgeMs: 60_000 })
  assert.equal(reads, 1, 'the new entry is fresh')
})
