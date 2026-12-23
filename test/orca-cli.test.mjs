import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { orcaCliPath } from '../src/worker/orca-cli.mjs'

const app = join('/', 'Programs', 'orca')
const cli = join(app, 'resources', 'bin', 'orca.exe')
const find = (options) => orcaCliPath({ env: {}, platform: 'win32', exists: (path) => path === cli, ...options })

test("the CLI is found beside Orca's own binary", () => {
  assert.equal(find({ execPath: join(app, 'Orca.exe') }), cli)
})

test("in Orca's Bun runtime the CLI comes from the resources folder Orca names", () => {
  const env = { ORCA_APP_RESOURCES_PATH: join(app, 'resources') }
  assert.equal(find({ env, execPath: join(app, 'resources', 'runtime', 'bun-aot', 'orca-runtime.exe') }), cli)
  // Orca may download the runtime to its data folder instead, away from its resources.
  assert.equal(find({ env, execPath: join('/', 'data', 'orca-runtime.exe') }), cli)
})

test('a resources folder without the CLI falls back to the binary, then to none', () => {
  const env = { ORCA_APP_RESOURCES_PATH: join('/', 'checkout') }
  assert.equal(find({ env, execPath: join(app, 'Orca.exe') }), cli)
  assert.equal(find({ env, execPath: join('/', 'elsewhere', 'node') }), null)
})
