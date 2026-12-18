/**
 * Run every test suite in one command.
 *
 * The five offline suites need nothing but Node, so they always run. `e2e` and `register` need a
 * live Jupyter server and (for `register`) the DSH packages; running them against a server that
 * is not there produces a wall of connection errors that says nothing about the change. They are
 * therefore included only when `JUPYTER_TEST_URL` is set:
 *
 *   npm test
 *   JUPYTER_TEST_URL=http://127.0.0.1:9004/lab JUPYTER_TEST_PASSWORD=... npm test
 *
 * @module dsh-jupyterlab/scripts/test-all
 */

import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const suites = [
  'test/transport.mjs',
  'test/ipynb.mjs',
  'test/notebook.mjs',
  'test/activity.mjs',
  'test/client.mjs',
]

const online = process.env.JUPYTER_TEST_URL !== undefined
if (online) suites.push('test/e2e.mjs', 'test/register.mjs')

const failed = []
for (const suite of suites) {
  console.log(`\n=== ${suite} ===`)
  const result = spawnSync(process.execPath, [suite], { cwd: root, stdio: 'inherit' })
  if (result.status !== 0) failed.push(suite)
}

console.log(`\n${suites.length - failed.length}/${suites.length} suites passed`)
if (!online) console.log('(e2e and register skipped; set JUPYTER_TEST_URL to include them)')
for (const suite of failed) console.error(`  FAILED ${suite}`)
if (failed.length) process.exitCode = 1
