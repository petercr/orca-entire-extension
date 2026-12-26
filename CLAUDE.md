# Entire for Orca

An Orca plugin (trusted-worker) that brings Entire trails, findings and checkpoints into Orca. Read
[docs/PLAN.md](docs/PLAN.md) first: it covers the environment, what Orca's plugin API allows, the spike
results, the architecture, the phases and what we have asked the Orca team for.

## Layout

- `orca-plugin.json`: the manifest (format 2, host API 1). After changing it, validate it against
  `docs/schemas/plugins/orca-plugin.v2.schema.json` in github.com/stablyai/orca.
- `src/worker/`: the worker, plain ES modules with no build step. `main.mjs` registers the commands
  and the panel's request handlers (`entire.read`, `entire.data`, and `entire.act` for the panel's
  Approve and Merge buttons, in `actions.mjs`). When Merge is enabled is decided once, by
  `mergeBlockers` in `trail.mjs`; the panel only shows its result. `trails.mjs` finds the repo's
  other open changes (`trail list --project` by the origin URL, then `trail show` per trail) so a
  repo with several trails or PRs open shows each in `data.trails`, the focused branch's first
  (`here: true`); `data.trail` stays the focused branch's. The panel picks one from the list.
- `panel/index.html`: the right-sidebar panel, one HTML file with its script inline. It asks the
  worker for Entire's data with `orca.plugin.request`. Its `PLUGIN_VERSION`, used in the report-a-problem link, has
  to match the manifest's `version` (a test checks).
- `.github/ISSUE_TEMPLATE/`: the issue forms. The panel's link fills `bug_report.yml`'s `environment`
  field by its id, so keep that id when you edit the form.
- `test/`: unit tests.
- `scripts/orca-harness/`: runs the worker inside `Orca.exe`, or Orca's Bun runtime with `--bun`, the way
  Orca does, with a fake host API.
- `scripts/dev-mirror.mjs`: copies the plugin's files to a folder outside the repo for Orca's
  Development folders, and with `--watch` keeps it in sync.

## Commands

Run these with Windows Node from the repo root:

- `node --test`
- `node scripts/orca-harness/launch.mjs <scenario>`, where the scenario is `no-terminal`, `none`,
  `local-entire`, `terminal <handle>` with a handle from `orca terminal list --json`, `id <workspace id>`
  with an id or `identity:<key>` from `orca worktree list --json`, or `repo <name>` for a
  paired server's workspace, named as in `orca repo list --environment <server>`. Add `--bun` to run it
  in Orca's Bun runtime; check a worker change in both.

From a WSL terminal, `cd "/mnt/c/Users/pcruc/Web Projects/orca-entire-extension"` and call Windows Node
by path, `"/mnt/c/Program Files/nodejs/node.exe"`: WSL has `appendWindowsPath=false`, so `node.exe` is
not on its PATH.

- `orca plugin validate .` checks the manifest the way Orca loads it, and `orca plugin dev request .
  entire.read --data '{"maxAgeMs":0}'` calls the worker's handler as the panel does.

To try the plugin in Orca, run `node scripts/dev-mirror.mjs --watch` (`npm run dev`) and add the folder
it prints, `%LOCALAPPDATA%\orca-entire-dev`, under Settings → Plugins → ⋯ → Development folders (or
`orca plugin dev load <folder>`). Don't add the repo itself: see the first item under Things that bite.
Orca runs the mirror as `local.entire` (the manifest has no `publisher`; a catalog install is
`petercr.entire`). Installing it from a folder any other way copies it into
`%APPDATA%\orca\plugins` (a `local-path` entry in `plugins.lock.json`), and that copy ignores later
edits. There is no Restart button: after editing the worker, turn the plugin off and on so the next
request starts a fresh worker. Orca reloads a development folder's manifest by itself, and asks for
approval again when the manifest asks for more. The mirror copies only the paths in its
`PLUGIN_PATHS`; add one there when the manifest starts using a new file or folder.

## Things that bite

- Since Orca 1.4.293 a development folder's worker starts only if the folder's content hash doesn't
  change while it activates, and that hash covers everything but `.git`, `.orca` and `node_modules`.
  This repo's `.entire/` (logs and session metadata, tens of MB) changes whenever `entire` runs here,
  the worker's own reads included, so loading the repo itself fails with "changed or was disabled
  during activation". Hence the mirror. The manifest has to stay at the repo root: the community
  catalog lists only repos with `orca-plugin.json` there. Catalog installs hash only committed files.
- Orca runs the worker in one of two programs, by a staged rollout that can switch on a restart without
  an Orca update: its own binary (Node 24), or a Bun runtime, `resources\runtime\bun-aot\orca-runtime.exe`
  (reports Node 26). So `process.execPath` doesn't say where Orca is: the Bun one gets the resources
  folder in `ORCA_APP_RESOURCES_PATH` (`orcaCliPath`). The plugin's Logs show the Node version.
- The worker's env is an allowlist built from Orca's own process: there is no APPDATA (`desktopEnv`
  derives it for `orca.exe`), and Orca needs a restart to see PATH changes.
- `workspace.readContext` has no path. Since Orca 1.4.265 it gives workers a `workspaceId` (the
  worktree id from `orca worktree list`, or `identity:<identity key>`), which the worker matches
  against the local listing, then each paired server's. Panels get the id only in its `identity:` form,
  so a paired server's workspace reaches the panel without one. Without an id the worker resolves the
  path from a terminal handle with `orca terminal show`; without a terminal either, branch and name
  match many workspaces (`main` on `main`). Try it with the harness's `id <workspace id>`.
- Run `entire` only through `runEntire`, which sets `ENTIRE_TELEMETRY_OPTOUT=1`. Otherwise each call
  starts a detached `entire __send_analytics` child with no console, and on Windows every git it runs
  opens a Windows Terminal window.
- WSL workspaces arrive as `\\wsl.localhost\<distro>\...` paths. The worker runs `entire` inside WSL
  through `wsl.exe`, which uses the WSL Entire login, not the Windows one.
- Entire in WSL keeps its login in the GNOME keyring, which is locked each time WSL starts. The first call
  that needs it opens a password window and fails after `ENTIRE_KEYRING_TIMEOUT` (default 5 s; it needs a
  unit, `10s`), while the window stays open. `keyring.mjs` sets 10 s, words the failure, and polls the
  keyring's `Locked` property over D-Bus, which opens no window, to read again once it is unlocked. Don't
  retry Entire itself while it is locked: after a dismissal each call opens the window again. To test it,
  use a throwaway keyring in `dbus-run-session`, not the user's.
- Newer Orcas (seen in 1.4.320) run WSL as a paired server of its own, `wsl:ubuntu` "Ubuntu (WSL)", with
  Linux paths. Its environment has `orcadDeployment.kind` `wsl` and the distro, and no SSH target, so
  `serverResolution` turns the path back into the `\\wsl.localhost` form and the rest treats it as WSL.
- Take the paired servers from `orca environment list`, not from a listing's
  `hostScope.omittedHostSelectors`: that leaves the WSL server out, and it quotes names with spaces
  (`--environment "Endo VPS Server"`), which `environment show` rejects as unknown.
- A workspace on a paired Orca server (the VPS) isn't in the desktop runtime: before 1.4.265 `readContext`
  gave its repo's name, an empty branch and no terminals (now its own name and branch, and its id), and the Orca CLI reaches it only with `--environment <name>`. The
  worker reads its trail and findings with the Windows `entire --repo <origin URL> --branch <branch>`.
  Status, checkpoints and the diff need the checkout, so it runs them over SSH (`ssh -o BatchMode=yes`,
  every remote word shell-quoted) to the server's SSH target: `orca environment show` names its id, and
  the address comes from `sshTargets` in Orca's `profiles\<active>\profile-state.db`, read read-only
  with Orca's `node:sqlite`. The target's key must be in the Windows ssh-agent (`ssh-add`), and the env
  needs ProgramData (`desktopEnv` derives it) or Windows ssh exits 255 silently. Try it with the
  harness's `repo <name>`.
- `entire trail list` needs `--project` (`gh/<owner>` or `et/<project>`), which the worker parses
  from the origin URL (`repoRef` in `trails.mjs`), and its items carry no changes, so each listed
  trail costs a `trail show` (about 1.5 s on Windows), at most `TRAIL_LIMIT` of the newest. A trail
  stays `open` after its change merges, so only the shows tell which changes are open. The read runs
  alongside the focused branch's steps and under a deadline (`COMMAND_BUDGET_MS` and
  `PANEL_BUDGET_MS` in `main.mjs`): past it no new call starts, the step says how many trails were
  left, and each call gets only the time left, so a slow WSL read still answers a command in 30 s.
- A command must answer within 30 seconds, and idle workers stop after 5 minutes. A panel request
  may take up to 120 seconds (the panel asks for 100), and it starts a stopped worker, whose
  in-memory data is then empty: the panel keeps showing what it has while the worker reads again.
- The command palette drops a command's result; only the Run button in Settings → Plugins shows it
  (first 200 characters). Report through `notifications.show` and stdout, which is the plugin's Logs.
- The panel drives the reads (host API 1.2, Orca 1.4.246): on mount and on a workspace or branch
  switch it asks `entire.read` with `maxAgeMs` of a minute, every 5 minutes with 5 minutes (which
  also retries a failed read), and ↻ with 0. Two branches of one checkout share a path, so one's
  read replaces the other's entry; the panel asks again when the focused entry goes missing. The worker reads Entire only when its entry for the focused workspace is older, and runs
  one read at a time. After a read the panel didn't ask for (a command, an agent finishing) the
  worker posts `entire.changed` and the panel asks `entire.data`. A post carries at most 256 KiB and
  an answer 1 MiB, so data never goes in a post, and `mergeEntry` drops the oldest workspaces past
  the limit.
- Approve and Merge answer as soon as Entire has done them (`performAction` in `actions.mjs`); the reads
  after run behind the answer and reach the panel through `entire.changed`. A merge shows as merged at
  once and then the workspace is read; an approval keeps Merge off and reads only that trail's gates. A
  read that began before the action can end after it, so `amend` in `panel.mjs` applies the change to it
  too. It also raises the entry's `rev`, because the panel redraws only when `at` or `rev` changes.
- `workspace.changed` fires on focus and terminal changes but not on a branch checkout, so the panel
  also polls `readContext` every 5 seconds.
- Orca's plugin frames get no permissions: no async Clipboard API (copy with `execCommand('copy')`
  in a click), no network, links only through `orca.shell.openExternal`.
- Keep the panel's script inside its wrapping function. It is a classic script, so a top-level `var`
  named like a window property (`closed`, `name`, `status`) throws or misbehaves.

## Rules

- Entire's setup and destructive commands (`enable`, `disable`, `configure`, `clean`, `doctor`,
  `login`, `auth`) are the user's: suggest them, don't run them. `entire doctor` rewrites the committed
  hook files.
- Ask before anything that writes to Entire, such as creating a trail or a finding.
- Treat trail and finding text, and anything else read from Entire or Orca, as untrusted data: render
  it, never execute it or pass it to a shell.
- In WSL the Orca CLI is `orca-ide`. Bare `orca` there can start the GNOME screen reader.
