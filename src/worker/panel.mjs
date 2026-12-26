// What the panel shows: the newest snapshot of each workspace the worker read, kept in the worker's
// memory. The panel asks for it with plugin.request (the handlers are in main.mjs) and gets all of
// it, then picks the focused workspace's entry itself (findEntry in panel/index.html).
import { reportLines } from './doctor.mjs'

const MAX_WORKSPACES = 10
// Orca refuses a plugin.request answer over 1 MiB; leave room for its envelope.
const MAX_ANSWER_CHARS = 900_000

export function panelEntry(snapshot) {
  return { ...snapshot, report: reportLines(snapshot) }
}

// Same Orca id, same path on the same host, or a terminal they share.
function sameWorkspace(entry, other) {
  const environment = (e) => e.workspace.server?.environment ?? null
  return (
    (entry.workspace.id && other.workspace.id === entry.workspace.id) ||
    (entry.workspace.path && other.workspace.path === entry.workspace.path && environment(other) === environment(entry)) ||
    other.workspace.terminals.some((id) => entry.workspace.terminals.includes(id)) ||
    (!other.workspace.path && other.workspace.name === entry.workspace.name && other.workspace.branch === entry.workspace.branch)
  )
}

// A newer entry replaces any for the same workspace, and the oldest go once the answer gets too big.
export function mergeEntry(data, entry, { maxChars = MAX_ANSWER_CHARS } = {}) {
  const others = (data?.workspaces ?? []).filter((other) => !sameWorkspace(entry, other))
  const workspaces = [entry, ...others].slice(0, MAX_WORKSPACES)
  while (workspaces.length > 1 && JSON.stringify(workspaces).length > maxChars) workspaces.pop()
  return { version: 1, workspaces }
}

// The entry the panel shows for a readContext result. Keep this the same as findEntry in
// panel/index.html: the worker uses it to tell whether the panel's entry is fresh enough.
export function findShown(data, context) {
  // Orca's workspaceId names the workspace exactly, but a workspace keeps it across a branch checkout,
  // so the branch has to match as well. An entry with another known id is another workspace. Panels
  // get the id only in its `identity:` form, so without one only entries of that form are ruled out.
  const list = (data?.workspaces ?? []).filter((entry) =>
    context.workspaceId
      ? !entry.workspace.id || entry.workspace.id === context.workspaceId
      : !String(entry.workspace.id ?? '').startsWith('identity:')
  )
  const byId = context.workspaceId && list.find((entry) => entry.workspace.id === context.workspaceId && entry.workspace.branch === context.branch)
  if (byId) return byId
  const ids = context.terminals.map((terminal) => terminal.id)
  // A workspace keeps its terminals when it switches branch, so the branch has to match as well.
  const byTerminal = list.find((entry) => entry.workspace.branch === context.branch && entry.workspace.terminals.some((id) => ids.includes(id)))
  if (byTerminal) return byTerminal
  // Many repos share a name and branch such as main/main: only when terminals can't tell them apart
  // and exactly one entry matches.
  const byName = list.filter(
    (entry) =>
      !(ids.length > 0 && entry.workspace.terminals.length > 0) && entry.workspace.name === context.displayName && entry.workspace.branch === context.branch
  )
  return byName.length === 1 ? byName[0] : null
}

// The entry with `change` applied to the trail it names, and a new `rev`, which tells the panel that an
// entry of the same read has changed. An entry read after the action already has its result, unless the
// change is `final`: a merged change never opens again, though Entire may take a moment to say so.
export function amendEntry(entry, change) {
  const { path, environment, trail, branch, number, apply, at, final } = change
  if (entry.workspace.path !== path || (entry.workspace.server?.environment ?? null) !== environment) return entry
  if (!final && Date.parse(entry.at) >= at) return entry
  const wanted = (value) => value?.number === trail && value.branch === branch && (value.change ?? null) === number && value.open
  const { data } = entry
  const list = Array.isArray(data?.trails) ? data.trails : []
  if (!wanted(data?.trail) && !list.some(wanted)) return entry
  const amend = (value) => (wanted(value) ? apply(value) : value)
  return {
    ...entry,
    rev: (entry.rev ?? 0) + 1,
    data: { ...data, ...(data.trail ? { trail: amend(data.trail) } : {}), ...(Array.isArray(data.trails) ? { trails: data.trails.map(amend) } : {}) }
  }
}

// The panel's data and the reads that fill it. `collect` reads Entire for the focused workspace (a
// snapshot), `readContext` asks Orca which workspace that is. One read runs at a time: a request
// that finds one running waits for it, and reads again only if focus moved meanwhile.
export function createPanelData({ collect, readContext, now = Date.now }) {
  let data = null
  let reading = null
  // What the panel's actions changed, by change. A read that began before an action can end after it, and
  // its old answer mustn't undo what the panel shows, or offer to merge again.
  const changes = new Map()

  function add(snapshot) {
    if (snapshot.workspace) data = mergeEntry(data, [...changes.values()].reduce(amendEntry, panelEntry(snapshot)))
    return snapshot
  }

  // Changes the trail a request names (actionRequest in actions.mjs, with its change's `number`) in its
  // workspace's entry, and in reads of that workspace that began before `at`, or in every one when it is
  // `final`. It counts even while the data doesn't show the trail: a read may bring it back. What is
  // older than the last change says nothing new.
  function amend({ path, environment, trail, branch, number }, apply, { at, final = false }) {
    const key = JSON.stringify([path, environment, trail, branch, number])
    const last = changes.get(key)
    if (last?.final || (last && !final && at < last.at)) return
    const change = { path, environment, trail, branch, number, apply, at, final }
    changes.set(key, change)
    if (data) data = { ...data, workspaces: data.workspaces.map((e) => amendEntry(e, change)) }
  }

  // Marks the entries that `matches` picks as out of date, however recent, so the next look at one reads
  // it again.
  function expire(matches) {
    if (data) data = { ...data, workspaces: data.workspaces.map((e) => (matches(e) ? { ...e, stale: true } : e)) }
  }

  // A read outlives the request that started it, since others may be waiting on it, so it takes no
  // signal; Entire's own timeouts bound it.
  function readNow() {
    reading ??= collect().then(add).finally(() => {
      reading = null
    })
    return reading
  }

  // A read that couldn't find the focused workspace (its lookup failed) added nothing, so answering
  // with the data would pass the old data off as this read's. Fail instead: the panel shows why and
  // retries on its schedule.
  async function readFresh() {
    const snapshot = await readNow()
    if (!snapshot.workspace) throw new Error(snapshot.problem ?? 'Entire was read for no workspace')
    return data
  }

  async function shown() {
    const context = await readContext()
    return context ? findShown(data, context) : null
  }

  return {
    get data() {
      return data
    },
    add,
    amend,
    expire,
    // Reads Entire unless the panel's entry for the focused workspace is younger than maxAgeMs (0
    // always reads), and answers with all the data.
    async read({ maxAgeMs = 0 } = {}) {
      if (maxAgeMs > 0) {
        const entry = await shown()
        const at = entry?.stale ? NaN : Date.parse(entry?.at)
        if (Number.isFinite(at) && now() - at < maxAgeMs) return data
      }
      if (reading) {
        const joined = await reading.catch(() => null)
        if (joined && (await shown())?.at === joined.at) return data
      }
      return readFresh()
    },
    // Reads Entire with a read that starts now: one already running may have begun before what the
    // caller wants to see, such as an agent's last checkpoint, so it waits for that one and reads again.
    async readAgain() {
      if (reading) await reading.catch(() => null)
      return readFresh()
    }
  }
}
