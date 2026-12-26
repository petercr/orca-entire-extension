import test from 'node:test'
import assert from 'node:assert/strict'
import { entireEnv } from '../src/worker/entire-cli.mjs'

test("the plugin's Entire calls opt out of analytics and wait longer for a keyring, in WSL too", () => {
  const env = entireEnv({ PATH: 'C:\\bin' })
  assert.equal(env.PATH, 'C:\\bin')
  assert.equal(env.ENTIRE_TELEMETRY_OPTOUT, '1')
  // Entire ignores a timeout without a unit, and the call itself ends at 15 s.
  assert.match(env.ENTIRE_KEYRING_TIMEOUT, /^(?:[6-9]|1[0-2])s$/)
  assert.equal(env.WSLENV, 'ENTIRE_TELEMETRY_OPTOUT:ENTIRE_KEYRING_TIMEOUT')
})

test('an existing WSLENV keeps its entries', () => {
  assert.equal(entireEnv({ WSLENV: 'USERPROFILE/p' }).WSLENV, 'USERPROFILE/p:ENTIRE_TELEMETRY_OPTOUT:ENTIRE_KEYRING_TIMEOUT')
})
