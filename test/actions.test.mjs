import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { actionArgs, actionRequest, checkShown, confirmedEntry, entryHost, performAction, runAction } from '../src/worker/actions.mjs'
import { createPanelData } from '../src/worker/panel.mjs'
import { trailSummary } from '../src/worker/trail.mjs'

const WSL_A = '\\\\wsl.localhost\\Ubuntu\\home\\me\\a'
const WSL_B = '\\\\wsl.localhost\\Ubuntu\\home\\me\\b'

test('the panel asks only to approve or merge a numbered trail on a valid branch, in a named workspace', () => {
  assert.deepEqual(actionRequest({ action: 'approve', trail: 7, branch: 'feature/x', path: WSL_A }), {
    action: 'approve',
    trail: 7,
    branch: 'feature/x',
    path: WSL_A,
    environment: null
  })
  assert.equal(actionRequest({ action: 'merge', trail: 7, branch: 'x', path: '/srv/a', environment: 'vps' }).environment, 'vps')
  assert.throws(() => actionRequest({ action: 'close', trail: 7, branch: 'x', path: WSL_A }), /Unknown/)
  assert.throws(() => actionRequest({ action: 'toString', trail: 7, branch: 'x', path: WSL_A }), /Unknown/)
  assert.throws(() => actionRequest({ action: 'merge', trail: 0, branch: 'x', path: WSL_A }), /trail number/)
  assert.throws(() => actionRequest({ action: 'merge', trail: '7; rm', branch: 'x', path: WSL_A }), /trail number/)
  assert.throws(() => actionRequest({ action: 'merge', trail: 7, branch: '--force', path: WSL_A }), /branch/)
  assert.throws(() => actionRequest({ action: 'merge', trail: 7, branch: 'x' }), /workspace/)
  assert.throws(() => actionRequest({ action: 'merge', trail: 7, branch: 'x', path: WSL_A, environment: {} }), /paired server/)
  assert.throws(() => actionRequest(null), /Unknown/)
})

const trail = (extra) => ({ number: 7, branch: 'feature', open: true, blockers: [], ...extra })
const shown = (extra) => ({ data: { trail: trail(extra) } })

test('an action runs only on the trail its workspace shows, and a merge only with nothing blocking', () => {
  const approve = { action: 'approve', trail: 7, branch: 'feature' }
  const merge = { ...approve, action: 'merge' }
  assert.doesNotThrow(() => checkShown(approve, shown()))
  assert.doesNotThrow(() => checkShown(merge, shown()))
  assert.throws(() => checkShown(approve, null), /no longer shows trail #7/)
  assert.throws(() => checkShown(approve, shown({ number: 8 })), /no longer shows/)
  assert.throws(() => checkShown(approve, shown({ branch: 'main' })), /no longer shows/)
  assert.throws(() => checkShown(approve, shown({ open: false })), /isn't open/)
  // Approving doesn't wait on the gates; merging does.
  assert.doesNotThrow(() => checkShown(approve, shown({ blockers: ['Not approved yet'] })))
  assert.throws(() => checkShown(merge, shown({ blockers: ['Not approved yet', 'checks: 1 of 2 passed'] })), /can't merge yet: Not approved yet; checks/)
  assert.throws(() => checkShown(merge, shown({ blockers: undefined })), /refresh the panel/)
})

test("an action finds its trail among the repository's other open changes too", () => {
  const listed = { data: { trail: trail(), trails: [trail(), trail({ number: 9, branch: 'other' }), trail({ number: 9, branch: 'third', open: false })] } }
  assert.doesNotThrow(() => checkShown({ action: 'approve', trail: 9, branch: 'other' }, listed))
  assert.doesNotThrow(() => checkShown({ action: 'merge', trail: 7, branch: 'feature' }, listed))
  assert.throws(() => checkShown({ action: 'approve', trail: 9, branch: 'third' }, listed), /isn't open/)
  assert.throws(() => checkShown({ action: 'approve', trail: 9, branch: 'feature' }, listed), /no longer shows trail #9 on feature/)
  // Data from before the list existed still works by the focused branch's trail.
  assert.doesNotThrow(() => checkShown({ action: 'approve', trail: 7, branch: 'feature' }, shown()))
})

test('Entire gets the trail number and branch, and a paired server also gets the repository', () => {
  const request = { action: 'merge', trail: 7, branch: 'feature' }
  assert.deepEqual(actionArgs(request, { kind: 'wsl' }), ['trail', 'merge', '7', '--branch', 'feature'])
  assert.deepEqual(actionArgs({ ...request, action: 'approve' }, { kind: 'server', repo: 'https://example.com/r.git' }), [
    'trail',
    'approve',
    '7',
    '--branch',
    'feature',
    '--repo',
    'https://example.com/r.git'
  ])
})

// Two workspaces that both show trail #7 on feature: only the path tells them apart.
const entryAt = (path, server = null) => ({ at: 'now', workspace: { name: 'w', branch: 'feature', terminals: [], path, server }, data: { trail: trail() } })
const data = {
  workspaces: [entryAt(WSL_B), entryAt(WSL_A), entryAt('/srv/a', { environment: 'vps', branch: 'feature', repoUrl: 'https://example.com/a.git' })]
}

test('the confirmed workspace is found by its path and paired server, never by what has focus', () => {
  assert.equal(confirmedEntry(data, { path: WSL_A, environment: null }), data.workspaces[1])
  assert.equal(confirmedEntry(data, { path: '/srv/a', environment: 'vps' }), data.workspaces[2])
  assert.equal(confirmedEntry(data, { path: '/srv/a', environment: null }), null)
  assert.equal(confirmedEntry(data, { path: 'C:\\elsewhere', environment: null }), null)
})

test('Entire runs in the confirmed workspace even when another shows the same trail', async () => {
  const calls = []
  const run = async (host, args) => (calls.push({ host, args }), { code: 0, stdout: '', stderr: '' })
  const message = await runAction({ action: 'merge', trail: 7, branch: 'feature', path: WSL_A, environment: null }, { data, run })
  assert.equal(message, 'Merged trail #7 on feature.')
  assert.deepEqual(calls, [{ host: { kind: 'wsl', distro: 'Ubuntu', path: '/home/me/a' }, args: ['trail', 'merge', '7', '--branch', 'feature'] }])

  calls.length = 0
  await runAction({ action: 'approve', trail: 7, branch: 'feature', path: '/srv/a', environment: 'vps' }, { data, run })
  assert.equal(calls[0].host.kind, 'server')
  assert.deepEqual(calls[0].args, ['trail', 'approve', '7', '--branch', 'feature', '--repo', 'https://example.com/a.git'])

  // A workspace the worker has no entry for runs nothing.
  calls.length = 0
  await assert.rejects(runAction({ action: 'approve', trail: 7, branch: 'feature', path: 'C:\\gone', environment: null }, { data, run }), /no longer shows trail #7/)
  assert.equal(calls.length, 0)
})

test("a paired server's entry without its repository can't be acted on", () => {
  assert.throws(() => entryHost(entryAt('/srv/a', { environment: 'vps', branch: 'feature' })), /doesn't know \/srv\/a on vps's repository/)
  assert.deepEqual(entryHost(entryAt('C:\\web')), { kind: 'local', path: 'C:\\web' })
})

test("Entire's refusal comes back as the action's error", async () => {
  const run = async () => ({ code: 1, stdout: '', stderr: 'blocking gate failed: approvals\nmore' })
  await assert.rejects(runAction({ action: 'merge', trail: 7, branch: 'feature', path: WSL_A, environment: null }, { data, run }), /Entire refused to merge trail #7: blocking gate failed: approvals$/)
})

// A panel showing one real trail in WSL_A, whose reads and Entire calls finish when the test says so.
const rawTrail = JSON.parse(await readFile(new URL('./fixtures/trail-show.json', import.meta.url), 'utf8'))
const settle = () => new Promise((resolve) => setImmediate(resolve))

function acting({ blockers = [] } = {}) {
  let clock = 1000
  const reads = []
  const calls = []
  let announced = 0
  const change = rawTrail.changes.find((value) => value.current) ?? rawTrail.changes[0]
  const value = { ...trailSummary(rawTrail, { findings: { trail: { base: 'main' }, counts: { Open: 3 } } }), changeStatus: 'open', open: true, blockers, here: true }
  const snapshot = (at) => ({ at: new Date(at).toISOString(), steps: [], workspace: { name: 'a', branch: value.branch, terminals: [], path: WSL_A }, data: { trail: value, trails: [value] } })
  const panel = createPanelData({
    collect: () => {
      const at = clock
      return new Promise((resolve) => reads.push(() => resolve(snapshot(at))))
    },
    readContext: async () => null
  })
  panel.add(snapshot(clock))
  const run = (host, args) => new Promise((resolve) => calls.push({ args, finish: (stdout = '', code = 0) => resolve({ code, stdout, stderr: code ? 'offline' : '' }) }))
  const start = (action) =>
    performAction({ action, trail: value.number, branch: value.branch, path: WSL_A, environment: null }, { panel, run, announce: () => announced++, now: () => clock, log: { log() {}, error() {} } })
  // Entire's answer to `trail show` once every gate passed, or with the approval still missing.
  const answer = (approved) => {
    const gates = change.mergeability.gates.map((gate) => ({ ...gate, status: approved || gate.gate_type !== 'approvals' ? 'passed' : 'failed' }))
    const now = { ...change, status: 'open', mergeability: { ...change.mergeability, mergeable: approved, conflict_status: 'clean', gates } }
    return JSON.stringify({ ...rawTrail, status: 'open', changes: rawTrail.changes.map((value) => (value === change ? now : value)) })
  }
  return { panel, reads, calls, answer, snapshot, start, tick: () => (clock += 1000), shown: () => panel.data.workspaces[0], announced: () => announced }
}

test('a merge answers once Entire has merged, showing the change merged, and reads the rest after', async () => {
  const { reads, calls, start, tick, shown } = acting()
  const merging = start('merge')
  tick()
  calls[0].finish()
  const { message, data, settled } = await merging
  assert.match(message, /^Merged trail/)
  for (const value of [data.workspaces[0].data.trail, data.workspaces[0].data.trails[0]]) {
    assert.equal(value.changeStatus, 'merged')
    assert.equal(value.open, false)
  }
  assert.equal(shown().rev, 1, 'the same read, changed: the panel draws it again')
  assert.equal(reads.length, 1, 'the full read is still running behind the answer')
  tick()
  reads.shift()()
  await settled
  // Entire may still call the change open for a moment after merging it.
  assert.equal(shown().data.trail.changeStatus, 'merged')
})

test("a read that began before a merge can't show the change open again", async () => {
  const { panel, reads, calls, start, tick, shown } = acting()
  const before = panel.read()
  tick()
  const merging = start('merge')
  calls[0].finish()
  await merging
  reads.shift()()
  await before
  assert.equal(shown().data.trail.changeStatus, 'merged')
  assert.notDeepEqual(shown().data.trail.blockers, [])
})

test('an approval answers at once with Merge off, then only the trail is read to update its gates', async () => {
  const { reads, calls, answer, start, tick, shown, announced } = acting({ blockers: ['Not approved yet (0 of 1)'] })
  const approving = start('approve')
  tick()
  calls[0].finish()
  const { data, settled } = await approving
  assert.match(data.workspaces[0].data.trail.blockers.join(), /being checked again/)
  assert.equal(announced(), 0)
  assert.deepEqual(calls[1].args, ['trail', 'show', String(rawTrail.number), '--json'])

  calls[1].finish(answer(true))
  await settled
  assert.deepEqual(shown().data.trail.blockers, [])
  assert.equal(shown().data.trail.findings.open, 3, 'what an approval leaves alone stays')
  assert.equal(shown().data.trail.base, 'main')
  assert.equal(announced(), 1)
  assert.equal(reads.length, 0)
})

test("when the gates can't be read alone, the whole workspace is read, and Merge stays off until then", async () => {
  const { reads, calls, start, tick, shown } = acting({ blockers: ['Not approved yet (0 of 1)'] })
  const approving = start('approve')
  tick()
  calls[0].finish()
  const { settled } = await approving
  tick()
  calls[1].finish('', 1)
  await settle()
  assert.equal(reads.length, 1)
  assert.match(shown().data.trail.blockers.join(), /being checked again/)
  reads.shift()()
  await settled
  assert.deepEqual(shown().data.trail.blockers, ['Not approved yet (0 of 1)'], "a read that began after the approval is Entire's word")
})

test('an action Entire refuses changes nothing the panel shows', async () => {
  const { reads, calls, start, shown } = acting()
  const merging = start('merge')
  calls[0].finish('', 1)
  await assert.rejects(merging, /refused to merge/)
  assert.equal(shown().data.trail.open, true)
  assert.equal(shown().rev, undefined)
  assert.equal(reads.length, 0)
})

test('a slow gate check of an earlier approval never replaces a later one', async () => {
  const { calls, answer, start, tick, shown } = acting({ blockers: ['Not approved yet (0 of 1)'] })
  tick()
  const first = start('approve')
  calls[0].finish()
  const { settled: slow } = await first
  tick()
  const second = start('approve')
  calls[2].finish()
  const { settled: quick } = await second
  calls[3].finish(answer(true))
  await quick
  assert.deepEqual(shown().data.trail.blockers, [])
  calls[1].finish(answer(false))
  await slow
  assert.deepEqual(shown().data.trail.blockers, [])
})

test('a merge is remembered though its trail left the panel while Entire merged', async () => {
  const { panel, calls, snapshot, start, tick, shown } = acting()
  const merging = start('merge')
  // The checkout went to another branch, whose read replaced this one's entry.
  panel.add({ ...snapshot(1500), data: {} })
  tick()
  calls[0].finish()
  await merging
  panel.add(snapshot(1200))
  assert.equal(shown().data.trail.changeStatus, 'merged')
})
