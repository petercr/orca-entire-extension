// Orca forks this module in a Node worker on the desktop host and calls activate once. Orca starts it
// for a command, an event, or the panel's first plugin.request, and stops it after 5 idle minutes;
// the panel's next request starts it again.
import { actionRequest, performAction } from './actions.mjs'
import { connectionNotice, connectionReport } from './doctor.mjs'
import { createKeyringWatch, lockedDistro } from './keyring.mjs'
import { createPanelData } from './panel.mjs'
import { collectSnapshot } from './snapshot.mjs'

// Entire writes its checkpoint data as an agent stops, so let it settle before reading.
const AGENT_SETTLE_MS = 3000
// How long a read may keep checking the repository's other trails. Orca drops a command's answer after
// 30 s, and the panel waits 100 s for its request; the focused branch's own steps come first either way.
const COMMAND_BUDGET_MS = 20_000
const PANEL_BUDGET_MS = 60_000
// After the keyring opens, the focused workspace is read again unless it was read this recently.
const UNLOCK_FRESH_MS = 60_000

export default function activate(orca) {
  const notify = (notice, signal) =>
    orca.host.call('notifications.show', notice, { signal }).catch((error) => {
      console.error(`Notification failed: ${error.message}`)
    })

  // Tells open panels to ask for the data again. A post carries at most 256 KiB, so the data
  // itself goes back through the panel's request.
  const announce = () => {
    try {
      orca.panels?.post('entire.changed', {})
    } catch (error) {
      console.error(`Posting to the panel failed: ${error.message}`)
    }
  }

  // Each snapshot's report also goes to the plugin's Logs, since the command palette drops a
  // command's result.
  const collect = async (budgetMs, signal) => {
    const snapshot = await collectSnapshot(orca, { signal, deadline: Date.now() + budgetMs })
    console.log(connectionReport(orca, snapshot))
    keyring.note(snapshot)
    return snapshot
  }

  // Only a read that found the workspace changed the data; a post after one that didn't would have the
  // panel fetch the old data and take it as news.
  const announceIfAdded = (snapshot) => {
    if (snapshot.workspace) announce()
    return snapshot
  }

  const panel = createPanelData({
    collect: () => collect(PANEL_BUDGET_MS).then(announceIfAdded),
    readContext: () => orca.host.call('workspace.readContext', {})
  })

  // What a locked keyring kept from the panel is out of date once it opens. The focused workspace is read
  // again now, any other when the user switches to it.
  const keyring = createKeyringWatch({
    onUnlock: async (distro) => {
      console.log(`The keyring in WSL ${distro} is open; reading Entire again`)
      panel.expire((entry) => lockedDistro(entry) === distro)
      announce()
      await panel.read({ maxAgeMs: UNLOCK_FRESH_MS })
    }
  })

  orca.panels?.handle('entire.data', async () => panel.data)
  orca.panels?.handle('entire.read', async (input) => panel.read({ maxAgeMs: Math.max(0, Number(input?.maxAgeMs) || 0) }))

  // Approve or merge the trail the panel showed in the workspace the click was in, and answer once Entire
  // has done it; the panel hears about the reads that follow through entire.changed. Only the panel's
  // confirmed click sends this; the worker never acts on its own.
  orca.panels?.handle('entire.act', async (input) => {
    const request = actionRequest(input)
    try {
      const { message, data } = await performAction(request, { panel, announce })
      return { message, data }
    } catch (error) {
      console.error(`Trail ${request.action} #${request.trail} on ${request.branch} failed: ${error.message}`)
      throw error
    }
  })

  // A command must answer within 30 seconds, so it reads on its own, under its own signal and budget.
  async function refresh(signal) {
    const snapshot = announceIfAdded(panel.add(await collect(COMMAND_BUDGET_MS, signal)))
    return connectionReport(orca, snapshot)
  }

  orca.commands.register('doctor', async (_args, { signal }) => {
    const report = await refresh(signal)
    await notify(connectionNotice(report), signal)
    return report
  })

  orca.commands.register('refresh', async (_args, { signal }) => {
    const report = await refresh(signal)
    const notice = connectionNotice(report)
    if (notice.title !== 'Entire: connected') await notify({ ...notice, title: 'Entire: panel updated with a problem' }, signal)
    return 'Panel updated'
  })

  // An agent finishing is when Entire has new checkpoints and sessions to show. Several finishing
  // together make one read.
  let timer = null
  orca.events.on('agent.status.changed', (event) => {
    if ((event.mainAgent?.state ?? event.state) !== 'done') return
    clearTimeout(timer)
    timer = setTimeout(() => {
      timer = null
      panel.readAgain().catch((error) => console.error(`Refresh failed: ${error.message}`))
    }, AGENT_SETTLE_MS)
  })
}
