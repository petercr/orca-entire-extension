// Runs inside Orca.exe or its Bun runtime (see launch.mjs), like Orca's plugin worker, with a fake host API.
import { pathToFileURL } from 'node:url'
import { join } from 'node:path'

const [pluginRoot, scenario, terminal] = process.argv.slice(2)
const load = (file) => import(pathToFileURL(join(pluginRoot, 'src', 'worker', file)).href)

// What workspace.readContext returns in each scenario. Before Orca 1.4.265 a paired server's workspace
// (a VPS) came as its repo's display name with no branch and no terminals; since then readContext
// gives workers a workspaceId, the worktree id from `orca worktree list` (with --environment for a
// server's) or `identity:` and its identity key, alongside the workspace's own name and branch.
const contexts = {
  repo: { branch: '', displayName: terminal, terminals: [] },
  id: { workspaceId: terminal, branch: 'main', displayName: 'main', terminals: [] },
  terminal: { branch: 'main', displayName: 'main', terminals: [{ id: terminal }] },
  'no-terminal': { branch: 'main', displayName: 'main', terminals: [] },
  none: null
}

if (scenario === 'local-entire') {
  // Resolution needs a terminal in a Windows workspace; check the local runner directly instead.
  const { runEntire, failureLine } = await load('entire-cli.mjs')
  const result = await runEntire({ kind: 'local', path: pluginRoot }, ['status', '--json']).catch((error) => ({ error }))
  console.log(result.error ? `✗ spawn: ${result.error.message}` : result.code === 0 ? `✓ local entire status (${result.ms} ms): ${result.stdout.slice(0, 160)}` : `✗ ${failureLine(result)}`)
} else if (!Object.hasOwn(contexts, scenario) || (['terminal', 'repo', 'id'].includes(scenario) && !terminal)) {
  console.log('Scenarios: terminal <handle>, repo <display name>, id <workspace id>, no-terminal, none, local-entire')
  process.exitCode = 1
} else {
  const { default: activate } = await load('main.mjs')
  const commands = new Map()
  const handlers = new Map()
  activate({
    api: { major: 1, minor: 2 },
    panels: {
      handle: (name, handler) => (handlers.set(name, handler), { dispose() {} }),
      post: (event) => console.log(`[post to panel] ${event}`)
    },
    host: {
      has: () => true,
      call: async (method, params) => {
        if (method === 'workspace.readContext') return contexts[scenario]
        if (method === 'notifications.show') {
          console.log(`[notification] ${params.title}`)
          return { delivered: true }
        }
        throw new Error(`unexpected host call ${method}`)
      }
    },
    commands: { register: (id, handler) => (commands.set(id, handler), { dispose() {} }) },
    events: { on: () => ({ dispose() {} }) },
    log: console.log
  })
  // The command logs its own report, which is what Orca shows under the plugin's Logs.
  await commands.get('doctor')(undefined, { signal: new AbortController().signal })
  // Then what the panel asks for: the data the command just read, fresh enough not to read again.
  const started = Date.now()
  const data = await handlers.get('entire.read')({ maxAgeMs: 60_000 }, { signal: new AbortController().signal }).catch((error) => {
    console.log(`[panel] entire.read failed, which the panel shows and retries in 5 minutes: ${error.message}`)
    process.exit()
  })
  const size = JSON.stringify(data).length
  console.log(`[panel] entire.read answered in ${Date.now() - started} ms: ${data?.workspaces.length ?? 0} workspace(s), ${size} characters (Orca's limit is 1 MiB)`)
}
