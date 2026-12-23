// Runs the worker the way Orca does, with its env allowlist: inside Orca.exe (ELECTRON_RUN_AS_NODE), or
// with --bun inside the Bun runtime that Orca is moving plugin workers to. Users can be on either.
// Usage (Windows Node): node scripts/orca-harness/launch.mjs [--bun] <terminal <handle> | repo <display name> | no-terminal | none | local-entire>
import { execFileSync, spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

if (process.platform !== 'win32') {
  console.error('Run this with Windows Node: it starts Orca.exe.')
  // WSL may keep Windows off its PATH (appendWindowsPath=false), so name node.exe by its path.
  if (process.env.WSL_DISTRO_NAME) {
    console.error('From WSL, in the repo under /mnt/c: "/mnt/c/Program Files/nodejs/node.exe" scripts/orca-harness/launch.mjs <scenario>')
  }
  process.exit(1)
}

const bun = process.argv.includes('--bun')
const [scenario = 'no-terminal', terminal] = process.argv.slice(2).filter((arg) => arg !== '--bun')
const pluginRoot = fileURLToPath(new URL('../..', import.meta.url))
const worker = fileURLToPath(new URL('worker.mjs', import.meta.url))
const orcaExe = process.env.ORCA_EXE ?? join(process.env.LOCALAPPDATA ?? '', 'Programs', 'orca', 'Orca.exe')
const resources = join(dirname(orcaExe), 'resources')

// PATH as a freshly started Orca would see it (machine + user, from the registry).
const registryPath = execFileSync('powershell.exe', ['-NoProfile', '-Command',
  "[Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')"],
  { encoding: 'utf8', windowsHide: true }).trim()

// Mirrors src/main/plugins/workers/parent-process/plugin-worker-env.ts in stablyai/orca, less what newer
// Orcas also pass (APPDATA, LOCALAPPDATA, PROGRAMDATA and more), so the worker is tested without them.
const ALLOW = ['HOME', 'USERPROFILE', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ', 'TMPDIR', 'TEMP', 'TMP',
  'SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR', 'COMSPEC', 'PATHEXT', 'PROCESSOR_ARCHITECTURE', 'NUMBER_OF_PROCESSORS']
const byUpper = new Map(Object.entries(process.env).map(([k, v]) => [k.toUpperCase(), v]))
const env = { PATH: registryPath, ...(bun ? { ORCA_APP_RESOURCES_PATH: resources, BUN_OPTIONS: '--smol' } : { ELECTRON_RUN_AS_NODE: '1' }) }
for (const key of ALLOW) {
  const value = byUpper.get(key)
  if (value !== undefined) env[key === 'SYSTEMROOT' ? 'SystemRoot' : key] = value
}

const args = [worker, pluginRoot, scenario, ...(terminal ? [terminal] : [])]
const [program, programArgs] = bun
  ? [join(resources, 'runtime', 'bun-aot', 'orca-runtime.exe'), ['--orca-internal-child', 'run-script', ...args]]
  : [orcaExe, args]
const result = spawnSync(program, programArgs, { env, encoding: 'utf8', windowsHide: true, timeout: 60_000 })
process.stdout.write(result.stdout || '')
process.stdout.write(result.stderr || '')
if (result.error) console.log(`launch error: ${result.error.message}`)
