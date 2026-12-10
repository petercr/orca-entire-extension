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
import { mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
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

async function listFiles (root, path) {
  const full = join(root, path)
  const info = await stat(full).catch(() => null)
  if (!info) return []
  if (info.isFile()) return [normalize(path)]
  if (!info.isDirectory()) return []
  const entries = await readdir(full, { withFileTypes: true })
  const nested = await Promise.all(entries.map((entry) => listFiles(root, join(path, entry.name))))
  return nested.flat()
}

// Refuse a folder that holds something other than an earlier mirror: sync deletes what the repo lacks.
async function checkTarget () {
  if (inside(target, resolve(repoRoot)) || inside(resolve(repoRoot), target)) {
    throw new Error(`${target} overlaps the repository; pick a folder outside it`)
  }
  const entries = await readdir(target).catch(() => null)
  if (!entries || entries.length === 0) return
  const manifest = await readFile(join(target, 'orca-plugin.json'), 'utf8').then(JSON.parse).catch(() => null)
  if (manifest?.id !== 'entire') throw new Error(`${target} is not empty and is not a mirror of this plugin`)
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
  for (const path of await listFiles(target, '.')) {
    if (wanted.has(path)) continue
    await rm(join(target, path))
    removed++
  }
  return { copied, removed, files: wanted.size }
}

async function main () {
  await checkTarget()
  await mkdir(target, { recursive: true })
  const first = await sync()
  console.log(`Mirrored ${first.files} files to ${target} (${first.copied} copied, ${first.removed} removed).`)
  if (!watching) {
    console.log(`In Orca, add that folder under Settings → Plugins → ⋯ → Development folders, or run: orca plugin dev load "${target}"`)
    return
  }
  console.log('Watching for edits; Ctrl-C stops.')
  let timer = null
  const schedule = () => {
    clearTimeout(timer)
    timer = setTimeout(() => {
      sync().then(({ copied, removed }) => {
        if (copied || removed) console.log(`${new Date().toLocaleTimeString()} synced: ${copied} copied, ${removed} removed`)
      }, (error) => console.error(`sync failed: ${error.message}`))
    }, 150)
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
