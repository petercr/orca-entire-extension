import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { desktopEnv, run } from './process.mjs'

// Orca's CLI ships in its resources folder. Orca runs the worker in one of two programs and may switch
// between them on a restart: its Bun runtime, which can live anywhere and gets the folder in
// ORCA_APP_RESOURCES_PATH, or Orca's own binary (ELECTRON_RUN_AS_NODE), which has the folder beside it.
// Verified on Windows; check the layout before relying on it on macOS.
export function orcaCliPath({ env = process.env, execPath = process.execPath, platform = process.platform, exists = existsSync } = {}) {
  const name = platform === 'win32' ? 'orca.exe' : 'orca'
  const folders = [env.ORCA_APP_RESOURCES_PATH, join(dirname(execPath), 'resources')].filter(Boolean)
  return folders.map((folder) => join(folder, 'bin', name)).find((cli) => exists(cli)) ?? null
}

// `environment` sends the command to a paired Orca server (a VPS, say) instead of this desktop's runtime.
export async function orcaCli(args, { signal, environment } = {}) {
  const cli = orcaCliPath()
  if (!cli) throw new Error(`Orca CLI not found in ${process.env.ORCA_APP_RESOURCES_PATH ?? 'ORCA_APP_RESOURCES_PATH (not set)'} or beside ${process.execPath}`)
  const name = `orca ${args.slice(0, 2).join(' ')}${environment ? ` on ${environment}` : ''}`
  const target = environment ? ['--environment', environment] : []
  const { code, stdout } = await run(cli, [...args, ...target, '--json'], { env: desktopEnv(), signal })
  let reply
  try {
    reply = JSON.parse(stdout)
  } catch {
    throw new Error(`${name} printed no JSON (exit ${code})`)
  }
  if (!reply.ok) throw new Error(`${name}: ${reply.error?.message ?? 'failed'}`)
  return reply.result
}
