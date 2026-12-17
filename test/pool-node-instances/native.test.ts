import type { PoolOptions } from 'vitest/node'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { createVitest } from 'vitest/node'
import { runInlineTests } from '#test-utils'
import { NodeInstancesPoolWorker } from '../../packages/pool-node-instances/src/pool.ts'
import { detect } from '../../packages/pool-node-instances/src/support.ts'

const isolated = `
  import { expect, test } from 'vitest'
  test('isolated', ({ task }) => {
    expect(process.env.VITEST_INSTANCE_MARKER).toBeUndefined()
    expect(globalThis.instanceMarker).toBeUndefined()
    process.env.VITEST_INSTANCE_MARKER = 'set'
    globalThis.instanceMarker = true
    task.meta.pid = process.pid
  })
`

test('reuses a process but isolates each file in a new Node.js environment', async () => {
  const { stderr, results } = await runInlineTests({
    'vitest.config.js': `
      import { nodeInstances } from '@vitest/pool-node-instances'
      export default { test: { pool: nodeInstances({ fallback: 'error' }), isolate: true, maxWorkers: 1 } }
    `,
    'first.test.js': isolated,
    'second.test.js': isolated,
  })
  expect(stderr).toBe('')
  expect(results.map((file) => file.state())).toEqual(['passed', 'passed'])
  const pids = results.flatMap((file) =>
    [...file.children.allTests()].map((testCase) => {
      const meta = testCase.meta()
      return 'pid' in meta ? meta.pid : undefined
    }),
  )
  expect(pids).toEqual([expect.any(Number), expect.any(Number)])
  expect(pids[0]).toBe(pids[1])
})

test.each([
  ['host', 'The child process did not start in time'],
  ['environment', 'The child process did not create the environment in time'],
  ['teardown', ''],
])('releases the worker slot after a blocked %s', async (phase, message) => {
  const support = detect()
  if ('reason' in support) {
    throw new Error(support.reason)
  }
  const ctx = await createVitest('test', { config: false, watch: false, maxWorkers: 1 })
  const root = mkdtempSync(join(tmpdir(), 'node-instances-start-'))
  const pidFile = join(root, 'pid')
  const options: PoolOptions = {
    project: ctx.getRootProject(),
    distPath: ctx.distPath,
    method: 'run',
    environment: { name: 'node', options: null },
    env: { ...process.env, BLOCK_PHASE: phase, PID_FILE: pidFile },
    execArgv: ['--require', join(import.meta.dirname, 'fixtures/startup/block.cjs')],
  }
  const context = {
    addon: support.addon,
    hostScript: join(import.meta.dirname, '../../packages/pool-node-instances/dist/host.cjs'),
    startTimeout: 2500,
    stopTimeout: 250,
    snapshot: false,
    resolveCache: true,
    inspector: false,
    memoryLimit: undefined,
  }
  try {
    const worker = new NodeInstancesPoolWorker(options, context)
    if (phase === 'teardown') {
      await worker.start()
      await expect.poll(() => existsSync(pidFile)).toBe(true)
      worker.send({ __vitest_worker_request__: true, type: 'stop' })
    } else {
      await expect(worker.start()).rejects.toThrow(message)
    }
    const pid = Number(readFileSync(pidFile, 'utf8'))
    await expect
      .poll(
        () => {
          try {
            process.kill(pid, 0)
            return true
          } catch (error) {
            if (error instanceof Error && 'code' in error && error.code === 'ESRCH') {
              return false
            }
            throw error
          }
        },
        { timeout: 4000 },
      )
      .toBe(false)
    const next = new NodeInstancesPoolWorker({ ...options, execArgv: [] }, context)
    await next.start()
    await next.stop()
  } finally {
    await ctx.close()
    rmSync(root, { recursive: true, force: true })
  }
})
