// The panel's two writes to Entire: approve a trail, and merge its change. Each runs only on a click
// the panel confirmed, and only on the workspace that click was in: the panel names it by its path
// (and paired server), the worker finds its own entry for it, checks the trail there, and runs Entire
// for that entry. Focus is not read again, so switching workspaces after the click can't redirect it.
import { failureLine, runEntire } from './entire-cli.mjs'
import { branchName, serverHost, workspaceHost } from './hosts.mjs'
import { trailSummary } from './trail.mjs'

const ACTIONS = {
  approve: { verb: 'approve', done: 'Approved' },
  merge: { verb: 'merge', done: 'Merged' }
}

// Entire merges on its server, which checks the gates first; give it longer than a read.
const ACTION_TIMEOUT_MS = 60_000

// The panel's input, checked: { action, trail, branch, path, environment }. Throws on anything else.
export function actionRequest(input) {
  const action = Object.hasOwn(ACTIONS, input?.action) ? input.action : null
  if (!action) throw new Error('Unknown trail action')
  const trail = Number(input.trail)
  if (!Number.isSafeInteger(trail) || trail < 1) throw new Error('No trail number to act on')
  const branch = branchName(input.branch)
  if (!branch) throw new Error('No valid branch to act on')
  if (typeof input.path !== 'string' || !input.path) throw new Error('No workspace to act in')
  const environment = input.environment ?? null
  if (environment !== null && typeof environment !== 'string') throw new Error('No valid paired server to act on')
  return { action, trail, branch, path: input.path, environment }
}

// The worker's entry for the workspace the click was in, or null.
export function confirmedEntry(data, { path, environment }) {
  return (data?.workspaces ?? []).find((entry) => entry.workspace.path === path && (entry.workspace.server?.environment ?? null) === environment) ?? null
}

// The trails the panel lists for an entry: the focused branch's and the repository's other open changes.
export function shownTrails(entry) {
  const data = entry?.data ?? {}
  return Array.isArray(data.trails) ? data.trails : data.trail ? [data.trail] : []
}

// The trail a request is for, as the entry shows it, or null.
export function requestedTrail(entry, { trail, branch }) {
  return shownTrails(entry).find((shown) => shown?.number === trail && shown.branch === branch) ?? null
}

// That workspace must still show the trail the click was for, and for a merge, nothing may block it.
export function checkShown(request, entry) {
  const { action, trail, branch } = request
  const value = requestedTrail(entry, request)
  if (!value) {
    throw new Error(`That workspace no longer shows trail #${trail} on ${branch}, so nothing was done. Check the panel and try again.`)
  }
  if (!value.open) throw new Error(`Trail #${trail}'s change on ${branch} isn't open, so there is nothing to ${ACTIONS[action].verb}.`)
  if (action === 'merge' && (!Array.isArray(value.blockers) || value.blockers.length)) {
    throw new Error(`Trail #${trail} can't merge yet: ${(value.blockers ?? ['refresh the panel first']).join('; ')}.`)
  }
}

// Where Entire runs for an entry: its checkout, or for a paired server's workspace, this desktop by
// repository. Both act on Entire's server, so a server workspace needs no SSH here.
export function entryHost(entry) {
  const { path, server } = entry.workspace
  if (!server) return workspaceHost(path)
  const host = serverHost({ environment: server.environment, path, repoUrl: server.repoUrl, branch: server.branch })
  if (!host.repo) throw new Error(`The panel doesn't know ${path} on ${server.environment}'s repository yet. Use ↻ and try again.`)
  return host
}

// --branch picks the change within the trail; a paired server's workspace also names the repository.
export function actionArgs({ action, trail, branch }, host) {
  const args = ['trail', action, String(trail), '--branch', branch]
  return host.kind === 'server' ? [...args, '--repo', host.repo] : args
}

// A merged change as the panel shows it, before Entire is read again.
export function asMerged(value) {
  return { ...value, changeStatus: 'merged', open: false, blockers: ['The change is merged'] }
}

// Approved, with its gates not read again yet: Merge stays off until Entire says what they are now.
export function asApproved(value) {
  return { ...value, blockers: ['the gates, being checked again after the approval'] }
}

// Reads one trail's gates again, much faster than the workspace's full read, and answers with a function
// that brings the shown trail up to date. An approval changes no findings or line counts, so those stay.
export async function readGates(request, { data, signal, run = runEntire } = {}) {
  const entry = confirmedEntry(data, request)
  const value = requestedTrail(entry, request)
  if (!value) throw new Error(`trail #${request.trail} on ${request.branch} is no longer shown`)
  const host = entryHost(entry)
  const args = ['trail', 'show', String(request.trail), ...(host.kind === 'server' ? ['--repo', host.repo] : []), '--json']
  const result = await run(host, args, { signal })
  if (result.code !== 0) throw new Error(failureLine(result, host))
  const fresh = trailSummary(JSON.parse(result.stdout), { findings: { trail: { base: value.base } }, branch: value.branch, repository: value.repository })
  if (fresh.number !== value.number || fresh.branch !== value.branch || fresh.change !== value.change) throw new Error(`Entire answered with another change than ${request.branch}`)
  const { status, changeStatus, merge, open, blockers } = fresh
  return (shown) => ({ ...shown, status, changeStatus, merge, open, blockers })
}

// Runs the action and answers as soon as Entire has done it: { message, data, settled }. Reading Entire
// again takes seconds, so that goes on behind the answer, and `announce` tells the panel about what it
// finds; `settled` resolves once it is over. `panel` is createPanelData's.
export async function performAction(request, { panel, announce, run = runEntire, now = Date.now, log = console } = {}) {
  const started = now()
  // Taken before Entire runs: a read meanwhile may replace the entry the click was on.
  const target = { ...request, number: requestedTrail(confirmedEntry(panel.data, request), request)?.change ?? null }
  const message = await runAction(request, { data: panel.data, run })
  const done = now()
  log.log(`${message.replace(/\.$/, '')} (${done - started} ms)`)
  const merged = request.action === 'merge'
  panel.amend(target, merged ? asMerged : asApproved, { at: done, final: merged })
  const data = panel.data
  // The action happened even if these reads fail; the panel's next read catches up.
  const readAll = () => panel.readAgain().catch((error) => log.error(`Reading Entire after the ${request.action} failed: ${error.message}`))
  const recheck = async () => {
    const at = now()
    try {
      panel.amend(target, await readGates(request, { data: panel.data, run }), { at })
      announce()
    } catch (error) {
      log.error(`Checking the gates of trail #${request.trail} failed: ${error.message}`)
      await readAll()
    }
  }
  return { message, data, settled: merged ? readAll() : recheck() }
}

// Runs the action for the confirmed workspace and answers with a line to show.
export async function runAction(request, { data, signal, run = runEntire } = {}) {
  const entry = confirmedEntry(data, request)
  checkShown(request, entry)
  const host = entryHost(entry)
  const result = await run(host, actionArgs(request, host), { signal, timeoutMs: ACTION_TIMEOUT_MS })
  if (result.code !== 0) throw new Error(`Entire refused to ${ACTIONS[request.action].verb} trail #${request.trail}: ${failureLine(result, host)}`)
  return `${ACTIONS[request.action].done} trail #${request.trail} on ${request.branch}.`
}
