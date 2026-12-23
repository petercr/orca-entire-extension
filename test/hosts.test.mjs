import test from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { branchName, entireCommand, gitCommand, safeRepoUrl, serverHost, shellQuote, workspaceHost, wslPath } from '../src/worker/hosts.mjs'

test('WSL UNC paths map to a distro and a Linux path', () => {
  assert.deepEqual(workspaceHost('\\\\wsl.localhost\\Ubuntu\\home\\peterc\\ccw'), {
    kind: 'wsl',
    distro: 'Ubuntu',
    path: '/home/peterc/ccw'
  })
  assert.deepEqual(workspaceHost('\\\\wsl$\\Ubuntu-22.04\\home\\me\\app'), {
    kind: 'wsl',
    distro: 'Ubuntu-22.04',
    path: '/home/me/app'
  })
  assert.deepEqual(workspaceHost('//wsl.localhost/Ubuntu/home/me'), { kind: 'wsl', distro: 'Ubuntu', path: '/home/me' })
})

test("a path from Orca's WSL server maps to the same host as its UNC path", () => {
  assert.equal(wslPath('Ubuntu', '/home/peterc/ccw'), '\\\\wsl.localhost\\Ubuntu\\home\\peterc\\ccw')
  assert.deepEqual(workspaceHost(wslPath('Ubuntu-22.04', '/home/me/my app')), { kind: 'wsl', distro: 'Ubuntu-22.04', path: '/home/me/my app' })
})

test('other paths stay local', () => {
  for (const path of ['C:/Users/pcruc/Web Projects/orca-entire-extension', 'C:\\repo', '/Users/me/repo']) {
    assert.deepEqual(workspaceHost(path), { kind: 'local', path })
  }
})

test('WSL commands keep each argument intact', () => {
  const { command, args } = entireCommand({ kind: 'wsl', distro: 'Ubuntu', path: '/home/me/a b' }, [
    'trail',
    'comment',
    'two words'
  ])
  assert.equal(command, 'wsl.exe')
  assert.deepEqual(args, [
    '-d',
    'Ubuntu',
    '--cd',
    '/home/me/a b',
    '-e',
    'bash',
    '-lc',
    'exec entire "$@"',
    'entire',
    'trail',
    'comment',
    'two words'
  ])
})

test('local commands run entire in the workspace', () => {
  assert.deepEqual(entireCommand({ kind: 'local', path: 'C:/repo' }, ['status', '--json']), {
    command: 'entire',
    args: ['status', '--json'],
    cwd: 'C:/repo'
  })
})

test("a paired server's workspace reads Entire from here, outside any checkout", () => {
  const host = serverHost({ environment: 'Endo VPS Server', path: '/home/ubuntu', repoUrl: 'git@github.com:petercr/endo.chat_backend.git', branch: 'main' })
  assert.equal(host.repo, 'git@github.com:petercr/endo.chat_backend.git')
  assert.deepEqual(entireCommand(host, ['trail', 'show']), { command: 'entire', args: ['trail', 'show'], cwd: tmpdir() })
  assert.throws(() => gitCommand(host, ['status']), /only on Endo VPS Server/)
})

test("a paired server's checkout runs Entire and git over SSH, every word quoted for the remote shell", () => {
  const target = { host: '203.0.113.10', port: 22, user: 'ubuntu' }
  const host = serverHost({ environment: 'VPS', path: "/home/ubuntu/it's here", repoUrl: 'git@github.com:a/b.git', branch: 'main', target })
  assert.deepEqual(host.remote, { kind: 'ssh', environment: 'VPS', target, path: "/home/ubuntu/it's here" })
  const { command, args } = entireCommand(host.remote, ['checkpoint', 'list', '--json'])
  assert.equal(command, 'ssh')
  assert.deepEqual(args.slice(0, -1), ['-n', '-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', '-p', '22', '--', 'ubuntu@203.0.113.10'])
  assert.equal(
    args.at(-1),
    `'bash' '-lc' 'cd -- "$1" && shift && exec "$@"' 'bash' '/home/ubuntu/it'\\''s here' 'env' 'ENTIRE_TELEMETRY_OPTOUT=1' 'entire' 'checkpoint' 'list' '--json'`
  )
  assert.match(gitCommand(host.remote, ['diff', '--shortstat', 'origin/main...HEAD']).args.at(-1), / 'git' 'diff' '--shortstat' 'origin\/main\.\.\.HEAD'$/)
})

test("without a saved port ssh gets no -p, so an ~/.ssh/config alias's Port applies", () => {
  const host = serverHost({ environment: 'VPS', path: '/r', repoUrl: 'git@github.com:a/b.git', branch: 'main', target: { host: 'vps', port: null, user: null } })
  assert.deepEqual(gitCommand(host.remote, ['status']).args.slice(0, -1), ['-n', '-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', '--', 'vps'])
})

test('without an SSH target the server host says why', () => {
  const host = serverHost({ environment: 'VPS', path: '/r', repoUrl: 'git@github.com:a/b.git', branch: 'main', remoteProblem: 'Orca has no SSH target for VPS' })
  assert.equal(host.remote, null)
  assert.equal(host.remoteProblem, 'Orca has no SSH target for VPS')
})

test('shell quoting keeps $, backticks and quotes literal', () => {
  assert.equal(shellQuote('$(rm -rf ~)`x`'), "'$(rm -rf ~)`x`'")
  assert.equal(shellQuote("a'b"), "'a'\\''b'")
  assert.equal(shellQuote(''), "''")
})

test('only plain remote URLs reach Entire as --repo', () => {
  for (const url of ['git@github.com:petercr/leadgen.git', 'https://github.com/petercr/leadgen.git', 'entire://aws-us-east-2.entire.io/et/entire-repos/x', 'ssh://git@host:22/a/b.git']) {
    assert.equal(safeRepoUrl(url), url)
  }
  for (const url of [null, '', '--upload-pack=x', '-o@x:y', 'https://a b', '/home/ubuntu/repo', 'git@host:a\nb']) {
    assert.equal(safeRepoUrl(url), null)
  }
})

test("server branches follow Git's ref rules, not the diff's narrower filter", () => {
  for (const name of ['main', 'fix/issue+620', 'feat/über', 'release@2', 'a.b/c-d_e', "it's,fine"]) {
    assert.equal(branchName(name), name)
  }
  for (const name of [null, '', '-x', '--upload-pack=x', '/a', 'a/', 'a//b', 'a..b', 'a.', 'a/.b', 'a.lock', 'a.lock/b', 'a b', 'a~1', 'a^', 'a:b', 'a?', 'a*', 'a[b', 'a\\b', 'a@{1}', '@', 'a\nb', 'x'.repeat(256)]) {
    assert.equal(branchName(name), null, String(name))
  }
  assert.equal(serverHost({ environment: 'VPS', path: '/r', repoUrl: 'git@github.com:a/b.git', branch: 'fix/issue+620' }).branch, 'fix/issue+620')
})