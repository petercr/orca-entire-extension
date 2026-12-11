// Copies the plugin's own files into a folder outside the repo, for Orca's Development folders.
// Since Orca 1.4.293 a development folder's worker starts only if the folder's content hash holds
// still while it activates, and the hash covers everything but .git, .orca and node_modules. This
// repo's .entire/ (Entire's logs and session metadata) changes whenever `entire` runs here, the
// worker's own reads included, so pointing Orca at the repo itself fails with "changed or was
// disabled during activation". Catalog installs hash only committed files and are not affected.
//
// Usage: node scripts/dev-mirror.mjs [--watch] [--to <folder>]
// The default folder is %LOCALAPPDATA%\orca-entire-dev (~/.cache/orca-entire-dev elsewhere).
import { watch } from 'node:fs'
import { lstat, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, normalize, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))

// What the plugin is made of: the manifest, what it points at (main, panels, cover) and the license.
// Add a path here when the manifest starts using a new file or folder.
const PLUGIN_PATHS = ['orca-plugin.json', 'LICENSE', 'src', 'panel', 'images/cover.jpg']

const args = process.argv.slice(2)
const watching = args.includes('--watch')
const toIndex = args.indexOf('--to')
const defaultTarget = process.env.LOCALAPPDATA
  ? join(process.env.LOCALAPPDATA, 'orca-entire-dev')
  : join(homedir(), '.cache', 'orca-entire-dev')
const target = resolve(toIndex >= 0 && args[toIndex + 1] ? args[toIndex + 1] : defaultTarget)

const inside = (child, parent) => child === parent || child.startsWith(parent.endsWith(sep) ? parent : parent + sep)

// The mirror marks itself as ours with this file, and sync deletes only in a folder that has it. It
// lives in .orca/, which Orca leaves out of a development folder's hash and which sync never touches.
const MARKER_DIR = '.orca'
const MARKER = join(MARKER_DIR, 'entire-dev-mirror.json')

// Regular files only: never follow a symbolic link, so neither copying nor cleanup can reach outside
// the folder it walks (Orca refuses links in plugin content anyway).
async function listFiles (root, path, skip = new Set()) {
  if (skip.has(normalize(path))) return []
  const full = join(root, path)
  const info = await lstat(full).catch(() => null)
  if (!info) return []
  if (info.isFile()) return [normalize(path)]
  if (!info.isDirectory()) return []
  const entries = await readdir(full, { withFileTypes: true })
  const nested = await Promise.all(entries.map((entry) => listFiles(root, join(path, entry.name), skip)))
  return nested.flat()
}

// Sync deletes whatever the repo lacks, so it works only in an empty folder or one it marked itself.
// A plugin manifest is no proof: another checkout of this plugin has one too, with its .git beside it.
async function claimTarget () {
  if (inside(target, resolve(repoRoot)) || inside(resolve(repoRoot), target)) {
    throw new Error(`${target} overlaps the repository; pick a folder outside it`)
  }
  const info = await lstat(target).catch(() => null)
  if (info && !info.isDirectory()) throw new Error(`${target} is not a folder`)
  const entries = info ? await readdir(target) : []
  if (entries.length > 0) {
    const marker = await readFile(join(target, MARKER), 'utf8').then(JSON.parse).catch(() => null)
    if (marker?.mirrorOf !== 'entire') {
      throw new Error(`${target} is not empty and was not made by this script; empty it, or pick another folder with --to`)
    }
    return
  }
  await mkdir(join(target, MARKER_DIR), { recursive: true })
  await writeFile(join(target, MARKER), JSON.stringify({ mirrorOf: 'entire', source: resolve(repoRoot) }, null, 2) + '\n')
}

async function sync () {
  const wanted = new Set((await Promise.all(PLUGIN_PATHS.map((path) => listFiles(repoRoot, path)))).flat())
  let copied = 0
  let removed = 0
  for (const path of wanted) {
    const source = await readFile(join(repoRoot, path))
    const destination = join(target, path)
    const current = await readFile(destination).catch(() => null)
    // Rewrite only what changed: Orca reloads the folder on every write.
    if (current && current.equals(source)) continue
    await mkdir(dirname(destination), { recursive: true })
    await writeFile(destination, source)
    copied++
  }
  for (const path of await listFiles(target, '.', new Set([MARKER_DIR]))) {
    if (wanted.has(path)) continue
    await rm(join(target, path))
    removed++
  }
  return { copied, removed, files: wanted.size }
}

async function main () {
  await claimTarget()
  const first = await sync()
  console.log(`Mirrored ${first.files} files to ${target} (${first.copied} copied, ${first.removed} removed).`)
  if (!watching) {
    console.log(`In Orca, add that folder under Settings → Plugins → ⋯ → Development folders, or run: orca plugin dev load "${target}"`)
    return
  }
  console.log('Watching for edits; Ctrl-C stops.')
  // One sync at a time: an edit during a run queues one more run once it ends, so an older run's
  // cleanup, working from its older list of files, can't delete what a newer one copied.
  let timer = null
  let running = false
  let again = false
  const run = async () => {
    if (running) {
      again = true
      return
    }
    running = true
    try {
      do {
        again = false
        const { copied, removed } = await sync().catch((error) => {
          console.error(`sync failed: ${error.message}`)
          return {}
        })
        if (copied || removed) console.log(`${new Date().toLocaleTimeString()} synced: ${copied} copied, ${removed} removed`)
      } while (again)
    } finally {
      running = false
    }
  }
  const schedule = () => {
    clearTimeout(timer)
    timer = setTimeout(run, 150)
  }
  // Folders recursively; a single file through its parent folder, without recursion, so the repo
  // root's watch doesn't follow .entire/.
  const watched = new Set()
  for (const path of PLUGIN_PATHS) {
    const full = join(repoRoot, path)
    const info = await stat(full).catch(() => null)
    const [folder, recursive] = info?.isDirectory() ? [full, true] : [dirname(full), false]
    if (!info || watched.has(folder)) continue
    watched.add(folder)
    watch(folder, { recursive }, schedule)
  }
}

main().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
