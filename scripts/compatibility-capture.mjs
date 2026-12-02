import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const version = process.versions.node.split('.').map(Number)
if (version[0] < 26 || (version[0] === 26 && version[1] < 10)) throw new Error('Node 26.10.0 or newer is required')
const args = process.argv.slice(2)
const mode = args[0]
const status = args[1] && resolve(args[1])
const upstream = args[2] && resolve(args[2])
if (!['--check', '--write'].includes(mode) || !status || !upstream || args.length !== 3) {
  throw new Error('Usage: node scripts/compatibility-capture.mjs --check|--write <pinned-status-checkout> <pinned-upstream-checkout>')
}
const revisions = [
  [status, '892bee04f1ea0fca4d91eaccef79641b1330dc05'],
  [upstream, '5453e1b537de314c313270a24b1450f137b43a9c'],
]
for (const [checkout, expected] of revisions) {
  const actual = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: checkout, encoding: 'utf8' }).trim()
  if (actual !== expected) throw new Error(`${checkout} is at ${actual}, expected ${expected}`)
  const trackedChanges = execFileSync('git', ['status', '--porcelain=v1', '--untracked-files=no'], { cwd: checkout, encoding: 'utf8' })
  if (trackedChanges.trim()) throw new Error(`${checkout} has modified tracked files; use a clean checkout for pinned evidence`)
  if (!existsSync(join(checkout, 'node_modules', '.bin', 'playwright'))) throw new Error(`Install dependencies in ${checkout} first`)
}
const copied = ['compatibility', 'playwright.compatibility.config.ts', 'playwright.worker-compatibility.config.ts']
for (const [checkout] of revisions) {
  for (const name of copied) {
    if (existsSync(join(checkout, name))) throw new Error(`Refusing to overwrite ${join(checkout, name)}`)
  }
}
const temp = mkdtempSync(join(tmpdir(), 'status-compatibility-'))
const installed = []
function run(checkout, command, args, extraEnv = {}, cwd = checkout) {
  execFileSync(command, args, { cwd, stdio: 'inherit', env: { ...process.env, PATH: `${dirname(process.execPath)}:${process.env.PATH ?? ''}`, ...extraEnv } })
}
try {
  for (const [checkout] of revisions) {
    for (const name of copied) {
      cpSync(join(root, name), join(checkout, name), { recursive: true, errorOnExist: true, force: false })
      installed.push(join(checkout, name))
    }
  }
  for (const [checkout, name] of [[status, 'node'], [upstream, 'upstream']]) {
    run(checkout, 'npm', ['run', 'build', '-w', '@bsp/shared'])
    run(checkout, process.execPath, ['node_modules/@playwright/test/cli.js', 'test', '--config', 'playwright.compatibility.config.ts'], {
      E2E_DATA_DIR: join(temp, `${name}-data`),
      COMPAT_NODE_OUTPUT: join(temp, `${name}.json`),
      COMPAT_REVISION: revisions.find(([path]) => path === checkout)[1],
    })
  }
  for (const workspace of ['@bsp/board', '@bsp/admin', '@bsp/status']) run(status, 'npm', ['run', 'build', '-w', workspace])
  run(status, process.execPath, [join(status, 'node_modules/@playwright/test/cli.js'), 'test', '--config', join(status, 'playwright.worker-compatibility.config.ts')], {
    COMPAT_WORKER_OUTPUT: join(temp, 'worker.json'),
    COMPAT_REVISION: revisions[0][1],
  }, join(status, 'apps/board'))
  const output = join(root, 'docs/src/compatibility/v1')
  if (mode === '--write') mkdirSync(output, { recursive: true })
  for (const name of ['node', 'upstream', 'worker']) {
    const actual = readFileSync(join(temp, `${name}.json`), 'utf8')
    const target = join(output, `${name}.json`)
    if (mode === '--write') writeFileSync(target, actual)
    else if (!existsSync(target) || actual !== readFileSync(target, 'utf8')) throw new Error(`Capture differs from ${target}`)
  }
  console.log(`Compatibility capture ${mode === '--write' ? 'written' : 'matches'}`)
} finally {
  for (const path of installed.reverse()) rmSync(path, { recursive: true, force: true })
  rmSync(temp, { recursive: true, force: true })
}
